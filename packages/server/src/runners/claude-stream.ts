import type { RunEvent, RunResult, RunStatus, TokenUsage, ToolCallSummary } from "@tilth/shared";
import { argsDigest } from "./digest.ts";

/**
 * Turns Claude Code's `--output-format stream-json --verbose` lines into
 * Tilth run events and a final RunResult. Everything CLI-specific about the
 * stream lives here, so a format change touches one file (risk R1).
 *
 * Line shapes observed with Claude Code 2.1.x (see docs/spikes.md):
 *   {type:"system", subtype:"init", tools:[...], model, mcp_servers:[{name,status}]}
 *   {type:"assistant", message:{content:[{type:"text"|"tool_use"|"thinking",...}], usage}}
 *   {type:"user", message:{content:[{type:"tool_result", tool_use_id, is_error, content}]}}
 *   {type:"result", subtype, is_error, result, usage, num_turns, permission_denials, terminal_reason, api_error_status}
 * Other types (hook events, status, rate_limit_event, ...) are ignored.
 */
export class ClaudeStreamParser {
  private readonly runId: string;
  private readonly allowed: Set<string>;
  private readonly emit: (e: RunEvent) => void;
  private readonly calls = new Map<string, ToolCallSummary>();
  private readonly order: string[] = [];
  private texts: string[] = [];
  private final: RunResult | null = null;
  /** Usage per API message id, as the assistant lines report it (last report wins). */
  private readonly perMessage = new Map<string, TokenUsage>();
  /** Lines that were not JSON; kept for error reports. */
  readonly junk: string[] = [];
  model: string | undefined;
  offeredTools: string[] = [];

  constructor(runId: string, allowedTools: readonly string[], emit: (e: RunEvent) => void) {
    this.runId = runId;
    this.allowed = new Set(allowedTools);
    this.emit = emit;
  }

  /** Feed one line of stdout. */
  line(raw: string): void {
    const s = raw.trim();
    if (!s) return;
    let msg: Record<string, unknown>;
    try {
      msg = JSON.parse(s) as Record<string, unknown>;
    } catch {
      if (this.junk.length < 50) this.junk.push(s.slice(0, 500));
      return;
    }
    switch (msg.type) {
      case "system":
        if (msg.subtype === "init") this.onInit(msg);
        break;
      case "assistant":
        this.onAssistant(msg);
        break;
      case "user":
        this.onUser(msg);
        break;
      case "result":
        this.onResult(msg);
        break;
    }
  }

  get result(): RunResult | null {
    return this.final;
  }

  get toolCalls(): ToolCallSummary[] {
    return this.order.map((id) => this.calls.get(id)!).filter(Boolean);
  }

  get partialText(): string {
    return this.texts.join("\n\n");
  }

  /**
   * Tokens reported so far by the assistant messages. The final `result` line
   * is the authority, but a run that is killed (timeout, cancel, server stop)
   * never prints one; this is what it spent up to then.
   */
  get usageSoFar(): TokenUsage {
    const total: TokenUsage = { inputTokens: 0, outputTokens: 0 };
    for (const u of this.perMessage.values()) {
      total.inputTokens += u.inputTokens;
      total.outputTokens += u.outputTokens;
      if (u.cacheReadTokens) total.cacheReadTokens = (total.cacheReadTokens ?? 0) + u.cacheReadTokens;
      if (u.cacheWriteTokens) total.cacheWriteTokens = (total.cacheWriteTokens ?? 0) + u.cacheWriteTokens;
    }
    return total;
  }

  private onInit(msg: Record<string, unknown>): void {
    this.model = typeof msg.model === "string" ? msg.model : undefined;
    this.offeredTools = Array.isArray(msg.tools) ? (msg.tools as unknown[]).map(String) : [];
  }

  private onAssistant(msg: Record<string, unknown>): void {
    const message = msg.message as { content?: unknown[]; id?: unknown; usage?: unknown } | undefined;
    // Sub-agent traffic is never expected (Task/Agent are forbidden) but is ignored if present.
    if (msg.parent_tool_use_id) return;
    if (message?.usage && typeof message.id === "string") {
      this.perMessage.set(message.id, readUsage(message.usage));
      this.emit({ type: "run.usage", runId: this.runId, usage: this.usageSoFar });
    }
    for (const block of message?.content ?? []) {
      const b = block as Record<string, unknown>;
      if (b.type === "text" && typeof b.text === "string" && b.text) {
        this.texts.push(b.text);
        this.emit({ type: "run.text", runId: this.runId, text: b.text });
      } else if (b.type === "tool_use" || b.type === "server_tool_use") {
        this.onToolUse(String(b.id ?? ""), String(b.name ?? ""), b.input, b.type === "server_tool_use");
      }
    }
  }

  private onToolUse(id: string, rawName: string, input: unknown, server: boolean): void {
    // Server-side web search shows up as server_tool_use "web_search"; it is the WebSearch tool.
    const name = server && rawName === "web_search" ? "WebSearch" : rawName;
    const digest = argsDigest(input);
    this.order.push(id);
    if (!this.allowed.has(name)) {
      this.calls.set(id, { name, argsDigest: digest, outcome: "refused" });
      this.emit({ type: "run.tool_refused", runId: this.runId, toolUseId: id, name, reason: "not on allowlist" });
      return;
    }
    this.calls.set(id, { name, argsDigest: digest, outcome: "ok" });
    this.emit({ type: "run.tool_call", runId: this.runId, toolUseId: id, name, argsDigest: digest, input: input ?? {} });
  }

  private onUser(msg: Record<string, unknown>): void {
    if (msg.parent_tool_use_id) return;
    const message = msg.message as { content?: unknown } | undefined;
    if (!Array.isArray(message?.content)) return;
    for (const block of message.content) {
      const b = block as Record<string, unknown>;
      if (b.type !== "tool_result") continue;
      const id = String(b.tool_use_id ?? "");
      const isError = b.is_error === true;
      const call = this.calls.get(id);
      if (call && call.outcome !== "refused") {
        call.outcome = isError ? (looksBlocked(b.content) ? "refused" : "error") : "ok";
        this.emit({ type: "run.tool_result", runId: this.runId, toolUseId: id, isError });
      }
    }
  }

  private onResult(msg: Record<string, unknown>): void {
    const usage = readUsage(msg.usage);
    this.emit({ type: "run.usage", runId: this.runId, usage });
    const text = typeof msg.result === "string" ? msg.result : this.partialText;
    const isError = msg.is_error === true || (typeof msg.subtype === "string" && msg.subtype.startsWith("error"));
    let status: RunStatus = "ok";
    let errorDetail: string | undefined;
    let resetsAt: string | undefined;
    if (isError) {
      const limit = detectUsageLimit(msg, text);
      if (limit) {
        status = "usage_limit";
        resetsAt = limit.resetsAt;
      } else {
        status = "error";
      }
      errorDetail = [msg.subtype, msg.terminal_reason, text].filter((x) => typeof x === "string" && x).join(": ");
    }
    // A denial recorded by the CLI downgrades the matching call to refused.
    for (const d of (msg.permission_denials as { tool_use_id?: string }[] | undefined) ?? []) {
      const c = d.tool_use_id ? this.calls.get(d.tool_use_id) : undefined;
      if (c) c.outcome = "refused";
    }
    const r: RunResult = {
      status,
      text: status === "ok" ? text : this.partialText,
      usage,
      toolCalls: this.toolCalls,
    };
    if (typeof msg.num_turns === "number") r.turns = msg.num_turns;
    if (errorDetail) r.errorDetail = errorDetail;
    if (resetsAt) r.resetsAt = resetsAt;
    this.final = r;
  }
}

function readUsage(u: unknown): TokenUsage {
  const x = (u ?? {}) as Record<string, unknown>;
  const n = (k: string) => (typeof x[k] === "number" ? (x[k] as number) : 0);
  const usage: TokenUsage = { inputTokens: n("input_tokens"), outputTokens: n("output_tokens") };
  if (n("cache_read_input_tokens")) usage.cacheReadTokens = n("cache_read_input_tokens");
  if (n("cache_creation_input_tokens")) usage.cacheWriteTokens = n("cache_creation_input_tokens");
  return usage;
}

function looksBlocked(content: unknown): boolean {
  const s = typeof content === "string" ? content : JSON.stringify(content ?? "");
  return /blocked|denied|not allowed|permission|No such tool/i.test(s);
}

/**
 * How a subscription usage limit is reported is not documented as a stable
 * contract. These patterns cover what has been seen; unknown wording falls
 * back to "error", which retries once and is then visible to the user.
 */
export function detectUsageLimit(msg: Record<string, unknown>, text: string): { resetsAt?: string } | null {
  const hay = `${text} ${typeof msg.error === "string" ? msg.error : ""}`;
  const m = /usage limit reached\|(\d{9,})/i.exec(hay);
  if (m) return { resetsAt: new Date(Number(m[1]) * 1000).toISOString() };
  if (/usage limit|hit your limit|limit reached|out of usage/i.test(hay)) return {};
  if (msg.api_error_status === 429 && /limit/i.test(hay)) return {};
  return null;
}
