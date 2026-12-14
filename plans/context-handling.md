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

## Todo list

1. Fix watermark/trim interaction (watermark-aware trim or identity-based `getMessagesSince`).
2. Mark `RoomChange`/`Action` entries distinctly in `formatEntry`.
3. Sync/await room state after room-change tools and leash-follows, or annotate snapshot.
4. Add repeat-call detector + near-duplicate sendMessage guard + nudge/force endTurn + per-turn message cap.
5. Label/group trailing user messages.
6. Merge consecutive same-role entries (respecting tool_calls/tool contract).
7. Token/char-budget trimming with minimum-recent floor (optional, low priority).
8. Verify against `llm.log` scenarios and debug server `/history` + `/snapshot`.