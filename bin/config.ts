/*
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *       http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

import { type RoomDefinition } from "bc-bot";
import { type CasinoConfig } from "./games/casino";

/**
 * Configuration for an optional activity layered on top of the base roleplay
 * bot. Activities are keyed by id in `LLMConfig.activities`; an activity is
 * enabled when its key is present and its value is not `false`.
 */
export interface ActivityConfig {
    enabled?: boolean;
    [key: string]: unknown;
}

/**
 * Riddle mode: the bot asks riddles from `bin/games/riddles/riddles.csv` and
 * tracks each player's progress. The LLM is the sole judge of a guess — it
 * sees the canonical answer in the room snapshot and calls `markRiddleResult`.
 */
export interface RiddlesConfig extends ActivityConfig {
    /** Number of riddles a player must solve to "finish". @default 10 */
    goal?: number;
    /** Path to the riddle table. @default "bin/games/riddles/riddles.csv" */
    csvPath?: string;
    /** Path to the persisted progress file. @default "riddles.state.json" */
    stateFile?: string;
    /**
     * Include each player's current riddle answer in the room snapshot so the
     * LLM can judge guesses. @default true
     */
    answersInContext?: boolean;
    /** How many riddles `getRiddles` returns by default. @default 5 */
    defaultBatchSize?: number;
    /**
     * Whisper every entering character once with the bot intro and a riddle
     * invite. Returning players get their progress instead. @default true
     */
    greetOnEnter?: boolean;
    /**
     * Text appended to the bot's bio advertising the mode. `{cmd}` is replaced
     * with the command name (`/bot riddles`).
     */
    bioLine?: string;
    /** Extra tools exposed beyond the defaults. */
    extraTools?: string[];
}

/**
 * Configuration for the LLM-powered roleplay bot.
 *
 * The LLM is expected to be served locally by llama-server, which exposes an
 * OpenAI-compatible `/v1/chat/completions` endpoint with native tool calling.
 */
export interface LLMConfig {
    /** Base URL of llama-server, e.g. "http://localhost:8080". */
    url: string;
    /**
     * Display name of the bot, used in the bio disclaimer so players can
     * tell it's an AI. If omitted, the bot's nickname is used.
     */
    botName?: string;
    /** Model name as served by llama-server. Optional; defaults to the loaded model. */
    model?: string;
    /** API key, if llama-server was started with --api-key. Optional. */
    apiKey?: string;
    /** Persona / system prompt describing who the bot is and how it should behave. */
    persona: string;
    /**
     * Whitelist of tool names the LLM may use. If omitted, all registered tools
     * (minus deniedTools) are available.
     */
    allowedTools?: string[];
    /** Blacklist of tool names the LLM must never use (e.g. destructive admin tools). */
    deniedTools?: string[];
    /**
     * Enable the room-management tools (searchRooms, roomInfo, joinRoom,
     * leaveRoom, createRoom, updateRoom, roomAdmin). @default true
     */
    roomTools?: boolean;
    /** Max tool-call iterations per agent turn. @default 5 */
    maxToolIterations?: number;
    /**
     * Hard cap on assistant messages per agent turn. When reached, the loop
     * stops and endTurn is forced. Bounds long tool-loop runs. @default 12
     */
    maxMessagesPerTurn?: number;
    /**
     * Delay (ms) between consecutive tool calls in a batch, so the game
     * server receives the resulting messages in a stable order. @default 150
     */
    toolCallDelayMs?: number;
    /** Debounce window (ms) before an LLM turn is triggered after events. @default 1500 */
    debounceMs?: number;
    /**
     * Max time (ms) to wait for the first pending event before a turn fires,
     * even if events keep arriving. Prevents a continuous event stream from
     * starving the debounce window indefinitely. @default 5000
     */
    debounceMaxWaitMs?: number;
    /**
     * Wait for all participants to stop typing (Status 'Talk' -> 'null')
     * before the debounce window fires a turn. When enabled, a 'Talk' status
     * from a participant restarts the debounce window, and the turn is held
     * (polled every ~500 ms) until no participant is still typing. @default true
     */
    waitForTyping?: boolean;
    /**
     * Idle-turn timer (ms). When set to a positive value, the bot arms a timer
     * after each turn ends; if no incoming events arrive within that window,
     * a proactive turn is fired (using the "continue the roleplay" prompt).
     * Any incoming event cancels the timer. Omit or set to 0 to disable.
     * @default 0 (disabled)
     */
    idleTurnMs?: number;
    /**
     * File path for the `!feedback` command log. Each feedback entry is
     * appended as a single line: `[<ISO timestamp>] <name> (<memberNumber>): <text>`.
     * @default "feedback.log"
     */
    feedbackFile?: string;
    /** Max chat-history messages kept in context. @default 40 */
    historyLength?: number;
    /**
     * Optional token budget for the rolling history, estimated as chars/4.
     * When set, trimming also drops the oldest entries until the estimate
     * fits, keeping a minimum-recent floor. Omit to disable (count-based
     * trimming only).
     */
    historyCharBudget?: number;
    /** Max characters of a character's bio (Description) shown in room state. 0 hides bios. @default 200 */
    bioLength?: number;
    /** Sampling temperature. @default 0.8 */
    temperature?: number;
    /** Max tokens per completion. @default 512 */
    maxTokens?: number;
    /**
     * Controls how much reasoning the model performs before responding.
     * Supported by OpenAI-compatible reasoning models (e.g. o1, Qwen3).
     * One of "low", "medium", "high". Omit to use the server default.
     */
    reasoningEffort?: "low" | "medium" | "high";
    /** Per-request timeout (ms). @default 120000 */
    timeoutMs?: number;
    /** Safewords that trigger an immediate strip + action suspension. @default ["red"] */
    safewords?: string[];
    /** How long (ms) to suspend LLM actions toward a character after a safeword. @default 600000 */
    safewordSuspendMs?: number;
    /** Max actions the bot may perform per minute. @default 10 */
    maxActionsPerMinute?: number;
    /** Per-target cooldown (ms) between actions on the same character. @default 5000 */
    targetCooldownMs?: number;
    /** Member numbers the bot must never act on (in addition to superusers). */
    protectedMembers?: number[];
    /**
     * Optional file path for full LLM logging. When set, every request
     * (complete prompt) and response (content, tool calls, usage) is appended
     * to this file as JSONL. llama-server's own logging is either an
     * overview or per-token, so this captures the in-between.
     */
    llmLog?: string;
    /**
     * Optional local port for the debug HTTP server. When set, the bot listens
     * on 127.0.0.1:<port> and exposes /status, /tools, /tool, /toollog,
     * /llmlog and /stop so the bot can be driven and inspected programmatically
     * while running against the live server.
     */
    debugPort?: number;
    /** Optional starting pose(s) applied to the bot itself on init. */
    startPose?: string[];
    /**
     * Optional activities layered on top of the base roleplay bot, keyed by
     * activity id (e.g. `"riddles": { "enabled": true, "goal": 10 }`).
     * An activity is enabled when its key is present and not `false`.
     */
    activities?: Record<string, ActivityConfig | false>;
    /**
     * Typed shorthand for the riddle activity. Ignored when
     * `activities.riddles` is also present.
     */
    riddles?: RiddlesConfig;
    /**
     * Optional curated item catalog the LLM may use. If omitted, the bot will
     * best-effort enumerate the asset catalog at runtime.
     */
    itemCatalog?: { group: string; name: string; description?: string }[];
}

export interface ConfigFile {
    user: string;
    password: string;
    env: "live" | "test";
    url?: string;
    game: string;
    superusers: number[];
    room: RoomDefinition;
    mongo_uri?: string;
    mongo_db?: string;
    members: number[];

    user2: string;
    password2: string;

    casino?: CasinoConfig;
    llm?: LLMConfig;
}
