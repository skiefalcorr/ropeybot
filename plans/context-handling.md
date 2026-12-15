# Context handling & trimming review — ropeybot LLM bot

## Root causes found

1. **Watermark/trim bug** — [`ContextBuilder.trim()`](../bin/llm/context.ts) splices the front of `history` past `maxHistory`, but [`executeTurn()`](../bin/llm/agent.ts) tracks `historyWatermark` as an index. After a trim, the watermark points past the newest entries, so `getMessagesSince` returns stale/empty and the model reasons off an old snapshot.
2. **`recordRoomChange`/`recordAction` render as plain assistant speech** — `formatEntry` gives assistant entries no type marker, so tool results and room changes look like dialogue the bot said; the model then "responds" to its own output and loops.
3. **Stale room snapshot** — room tools return before `conn.chatRoom` updates, so the fresh snapshot still shows the old room; the model trusts the snapshot and re-calls `roomInfo`/`createRoom`/`joinRoom`.
4. **No loop guard** — identical `sendMessage`/tool calls repeat; iteration cap not effectively enforced.
5. **Consecutive bare user messages** — snapshot + "Respond in character" stack as two unlabeled user messages.
6. **Count-based trimming** ignores token weight.

## Point 4 plan — loop guards in `executeTurn`

1. **Repeat-call detector.** Per-turn `Map<signature, count>`, signature = `toolName + JSON.stringify(sortedArgs)`. At count 3, inject a note: `"You called <name> with the same arguments 3 times. Vary it or move on."`
2. **Near-duplicate sendMessage guard.** Compare normalized `content` (lowercased, punctuation stripped) against the last N sent messages this turn; near-match counts as a repeat. Kills the turn-10 same-line loop.
3. **Nudge-to-endTurn.** On repeated repeats without `endTurn`, append `"You are repeating yourself. Finish with endTurn now."` and set a flag so the next iteration uses `tool_choice: "required"` with only `endTurn` in `tools` (llama-server supports `required`), forcing termination.
4. **Hard per-turn message cap.** Count assistant messages this turn; at `maxMessagesPerTurn` (default ~12) stop the loop and force `endTurn`. Bounds the 15-iteration runs in `llm.log`.
5. **Reset per turn.** All state lives inside `executeTurn`; no cross-turn leakage.

## Role merging (point 7)

Merge consecutive same-role entries in `toMessages()`/`getMessagesSince()`:
- Adjacent `user` entries collapse into one message, lines joined by `\n`, first timestamp kept.
- Adjacent `assistant` entries collapse similarly, but NEVER merge an assistant message carrying `tool_calls` with a following `tool` message (preserves the API contract).
- Removes the "3 user then 10 assistant" wall and clarifies the new-vs-old boundary.

## Token counting (point 6, optional)

Context length is a non-issue at 128k, so token-aware trimming is low priority. If added: estimate tokens as `chars/4` per entry and trim on a token budget with a minimum-recent-turns floor, instead of raw entry count.

## Root issue: tool calls flattened to plain text in history

The previous plan fixed markers and merging, but the model still sees its own tool calls as plain assistant text. In `llm.log` turns 6-14 the model "responds" to its own `[action]`/`[room-change]` lines and loops. The fix is to keep tool calls as real `tool_calls` + `tool` pairs in the messages array, exactly as the OpenAI-compatible contract expects.

### Target messages shape

```json
[
  { "role": "system", "content": "..." },
  { "role": "user", "content": "..." },
  {
    "role": "assistant",
    "content": "",
    "tool_calls": [
      { "id": "call_1", "type": "function", "function": { "name": "roll_dice", "arguments": { "sides": 20 } } }
    ]
  },
  { "role": "tool", "tool_call_id": "call_1", "name": "roll_dice", "content": "{\"result\": 17}" },
  {
    "role": "assistant",
    "content": "",
    "tool_calls": [
      { "id": "call_2", "type": "function", "function": { "name": "speak", "arguments": { "text": "Замок щёлкнул." } } }
    ]
  },
  { "role": "tool", "tool_call_id": "call_2", "name": "speak", "content": "{\"ok\": true}" },
  { "role": "user", "content": "..." }
]
```

Rules enforced by the new builder:
- Assistant messages that carry `tool_calls` always have an explicit empty `content: ""` (llama-server and ported Gemma 4 turn builders expect the field to exist).
- Every `tool` message carries both `name` and a matching `tool_call_id`; the canonical `chat_template.jinja` matches by `tool_call_id` with a fallback to `name`.
- Every `tool` message sits immediately after the `assistant` message that made the call; any other message between them breaks the jinja scan (`ns_tool_scan.stopped = true`).
- `reasoning_content` is only kept on assistant messages after the last `user` message (current turn). Older turns are sent without it, so the template's own trimming (`loop.index0 > ns_turn.last_user_idx`) removes past thoughts.

### Implementation plan

1. **HistoryEntry gains tool-call fields** (`bin/llm/context.ts`):
   - `toolCalls?: LLMToolCall[]` — the assistant's calls for this batch.
   - `toolResults?: { toolCallId: string; name: string; content: string }[]` — the matching results, in call order.
   - New `recordToolCall(batch)` writes one entry per tool batch (Option A: one assistant entry per batch, not per call).
   - `recordOutgoing`/`recordAction`/`recordRoomChange` stay for plain speech and manual `!tool` calls.

2. **`formatEntry` returns `LLMMessage[]`** instead of a single message:
   - Entry with `toolCalls` → `{ role: "assistant", content: "", tool_calls }` followed by one `{ role: "tool", tool_call_id, name, content }` per result.
   - Plain assistant entry → `{ role: "assistant", content }` (unchanged).
   - User entry → `{ role: "user", content }` (unchanged).

3. **`mergeConsecutive` / `toMessages` / `getMessagesSince` operate on `LLMMessage[]`**:
   - Never merge a message carrying `tool_calls`, and never merge a `tool` message into anything.
   - Only plain assistant/user text merges, as before.

4. **`executeTurn` records the whole batch** (`bin/llm/agent.ts`):
   - After executing a tool batch, call `recordToolCall` with the batch's calls + results instead of per-tool `recordOutgoing`/`recordAction`/`recordRoomChange`.
   - Manual `runTool` path keeps its existing per-call recording.
   - `reasoning_content` stays on the in-turn assistant message only; it is never written into history.

5. **Logger** (`bin/llm/llmLogger.ts`) already serialises `messages` verbatim, so the new shapes are logged correctly without changes.

### Todo list

1. Extend `HistoryEntry` with `toolCalls`/`toolResults` and add `recordToolCall`.
2. Rewrite `formatEntry` to emit `LLMMessage[]` with assistant `tool_calls` + `tool` pairs.
3. Update `mergeConsecutive`/`toMessages`/`getMessagesSince` for `LLMMessage[]`.
4. Record whole tool batches in `executeTurn`; keep manual path as-is.
5. Verify `reasoning_content` never persists across turns.
6. Verify against `llm.log` and debug server `/history` + `/snapshot`.