import {
  assertAllowlistSafe,
  type AgentRunner,
  type RunEvent,
  type RunRequest,
  type RunResult,
  type RunStatus,
  type TokenUsage,
} from "@tilth/shared";
import { argsDigest } from "./digest.ts";

/** One scripted reply. Anything left out gets a sensible default. */
export interface MockScript {
  text?: string;
  /** Delay before the run finishes, in ms. */
  delayMs?: number;
  status?: RunStatus;
  errorDetail?: string;
  usage?: Partial<TokenUsage>;
  toolCalls?: { name: string; input?: unknown; isError?: boolean }[];
  /** For review nodes: appended to the text as the review contract JSON. */
  review?: { score: number; verdict: "pass" | "revise"; issues?: unknown[] };
}

export type MockResponder = (req: RunRequest, callIndex: number) => MockScript;

export interface MockRunnerOptions {
  /** A fixed queue of replies, used in order; the last one repeats. */
  script?: MockScript[];
  /** Or a function, for replies that depend on the request. Wins over `script`. */
  responder?: MockResponder;
}

/**
 * Deterministic runner for tests and dry runs. Same request + same script gives
 * the same events and result. Enforces the same tool policy as the real runner.
 */
export class MockRunner implements AgentRunner {
  readonly name = "mock";
  readonly calls: RunRequest[] = [];
  private readonly opts: MockRunnerOptions;
  private readonly active = new Map<string, () => void>();

  constructor(opts: MockRunnerOptions = {}) {
    this.opts = opts;
  }

  async run(req: RunRequest, onEvent: (e: RunEvent) => void): Promise<RunResult> {
    assertAllowlistSafe(req.allowedTools);
    const index = this.calls.length;
    this.calls.push(req);
    const s = this.pick(req, index);

    onEvent({ type: "run.started", runId: req.runId, backend: this.name, model: `mock-${req.modelTier}`, tools: [...req.allowedTools] });

    const cancelled = await this.wait(req.runId, Math.min(s.delayMs ?? 0, req.timeoutMs));
    if (cancelled) return this.finish(req, onEvent, "cancelled", "", [], { inputTokens: 0, outputTokens: 0 });
    if ((s.delayMs ?? 0) > req.timeoutMs) {
      return this.finish(req, onEvent, "timeout", "", [], { inputTokens: 0, outputTokens: 0 }, "Timed out (mock)");
    }

    const toolCalls: RunResult["toolCalls"] = [];
    (s.toolCalls ?? []).forEach((c, i) => {
      const toolUseId = `mock_${req.runId}_${i}`;
      const digest = argsDigest(c.input);
      if (!req.allowedTools.includes(c.name)) {
        onEvent({ type: "run.tool_refused", runId: req.runId, toolUseId, name: c.name, reason: "not on allowlist" });
        toolCalls.push({ name: c.name, argsDigest: digest, outcome: "refused" });
        return;
      }
      onEvent({ type: "run.tool_call", runId: req.runId, toolUseId, name: c.name, argsDigest: digest, input: c.input ?? {} });
      onEvent({ type: "run.tool_result", runId: req.runId, toolUseId, isError: !!c.isError });
      toolCalls.push({ name: c.name, argsDigest: digest, outcome: c.isError ? "error" : "ok" });
    });

    let text = s.text ?? `Mock answer for ${req.runId}.`;
    if (s.review) text += `\n\n${JSON.stringify({ blocking: 0, issues: [], ...s.review })}`;
    if (text) onEvent({ type: "run.text", runId: req.runId, text });

    const usage: TokenUsage = {
      inputTokens: s.usage?.inputTokens ?? Math.ceil((req.systemPrompt.length + req.userPrompt.length) / 4),
      outputTokens: s.usage?.outputTokens ?? Math.ceil(text.length / 4),
    };
    if (s.usage?.cacheReadTokens) usage.cacheReadTokens = s.usage.cacheReadTokens;
    if (s.usage?.cacheWriteTokens) usage.cacheWriteTokens = s.usage.cacheWriteTokens;
    return this.finish(req, onEvent, s.status ?? "ok", text, toolCalls, usage, s.errorDetail);
  }

  async cancel(runId: string): Promise<void> {
    this.active.get(runId)?.();
  }

  private pick(req: RunRequest, index: number): MockScript {
    if (this.opts.responder) return this.opts.responder(req, index);
    const q = this.opts.script ?? [];
    return q[Math.min(index, q.length - 1)] ?? {};
  }

  private wait(runId: string, ms: number): Promise<boolean> {
    return new Promise((resolve) => {
      const t = setTimeout(() => {
        this.active.delete(runId);
        resolve(false);
      }, ms);
      this.active.set(runId, () => {
        clearTimeout(t);
        this.active.delete(runId);
        resolve(true);
      });
    });
  }

  private finish(
    req: RunRequest,
    onEvent: (e: RunEvent) => void,
    status: RunStatus,
    text: string,
    toolCalls: RunResult["toolCalls"],
    usage: TokenUsage,
    errorDetail?: string,
  ): RunResult {
    onEvent({ type: "run.usage", runId: req.runId, usage });
    onEvent({ type: "run.finished", runId: req.runId, status });
    const r: RunResult = { status, text, usage, toolCalls, turns: 1 };
    if (errorDetail) r.errorDetail = errorDetail;
    return r;
  }
}
