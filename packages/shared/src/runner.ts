/**
 * The agent runner contract (design §6.3). Every backend (headless Claude Code,
 * the Anthropic API, the mock) implements this, so the engine never knows which
 * one it is talking to.
 */

export type ModelTier = "fast" | "standard" | "deep";

export interface RunRequest {
  runId: string;
  /** Role + standing rules + output contract. */
  systemPrompt: string;
  /** Piece + inputs + board excerpt + delivered messages. */
  userPrompt: string;
  modelTier: ModelTier;
  /**
   * Explicit allowlist of tool names, in the backend's own naming
   * (`WebSearch`, `mcp__<server>__<tool>`). Empty means no tools at all.
   */
  allowedTools: string[];
  timeoutMs: number;
  /** Default 12. */
  maxTurns: number;
}

export type RunStatus = "ok" | "error" | "timeout" | "usage_limit" | "cancelled";

export interface TokenUsage {
  inputTokens: number;
  outputTokens: number;
  /** Prompt-cache reads/writes, reported separately; not part of inputTokens. */
  cacheReadTokens?: number;
  cacheWriteTokens?: number;
}

export interface ToolCallSummary {
  name: string;
  /** sha256 of the canonical JSON of the arguments; never the arguments themselves. */
  argsDigest: string;
  /**
   * ok: the tool ran and returned. error: it ran (or was attempted) and returned an error.
   * refused: the tool was not on the run's allowlist, or the backend or a hook blocked it.
   */
  outcome: "ok" | "error" | "refused";
}

export interface RunResult {
  status: RunStatus;
  text: string;
  usage: TokenUsage;
  toolCalls: ToolCallSummary[];
  errorDetail?: string;
  /** Number of model turns the backend reported, when it reports one. */
  turns?: number;
  /** When status is usage_limit and the backend says when the limit resets. */
  resetsAt?: string;
}

/** Streamed while a run is in progress; drives live icons and the water tank. */
export type RunEvent =
  | { type: "run.started"; runId: string; backend: string; model?: string; tools: string[] }
  | { type: "run.text"; runId: string; text: string }
  | {
      type: "run.tool_call";
      runId: string;
      toolUseId: string;
      name: string;
      argsDigest: string;
      /** The raw arguments. Kept in memory for the Stall comparison; never logged by default. */
      input: unknown;
    }
  | { type: "run.tool_result"; runId: string; toolUseId: string; isError: boolean }
  /** The model asked for a tool that is not on the allowlist. It never counts as a tool call. */
  | { type: "run.tool_refused"; runId: string; toolUseId: string; name: string; reason: string }
  | { type: "run.usage"; runId: string; usage: TokenUsage }
  | { type: "run.finished"; runId: string; status: RunStatus };

export interface AgentRunner {
  readonly name: string;
  run(req: RunRequest, onEvent: (e: RunEvent) => void): Promise<RunResult>;
  cancel(runId: string): Promise<void>;
}

export const DEFAULT_MAX_TURNS = 12;

export function emptyUsage(): TokenUsage {
  return { inputTokens: 0, outputTokens: 0 };
}
