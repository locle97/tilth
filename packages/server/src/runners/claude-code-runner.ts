import { spawn as nodeSpawn, type ChildProcess, type SpawnOptions } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import {
  assertAllowlistSafe,
  FORBIDDEN_TOOLS,
  SAFE_BUILTIN_TOOLS,
  type AgentRunner,
  type ModelTier,
  type RunEvent,
  type RunRequest,
  type RunResult,
  type RunStatus,
} from "@tilth/shared";
import { ClaudeStreamParser } from "./claude-stream.ts";

export type SpawnFn = (cmd: string, args: string[], opts: SpawnOptions) => ChildProcess;

export interface ClaudeCodeRunnerOptions {
  /** Path to the CLI. Default `claude` on PATH. */
  command?: string;
  /** Tier → model id or alias. Blueprints store tiers so they survive renames (§6.3). */
  models?: Record<ModelTier, string>;
  /**
   * MCP servers to expose, as a JSON string or file path for `--mcp-config`.
   * With `strictMcp` (default true) nothing else from the user's config is loaded.
   */
  mcpConfig?: string;
  strictMcp?: boolean;
  /**
   * Extra settings JSON for `--settings`, used for PreToolUse hooks (Stall commit).
   * User/project/local settings files are never loaded for farmhand runs.
   */
  settings?: string;
  /** "replace" swaps Claude Code's coding prompt for ours (default); "append" adds to it. */
  systemPromptMode?: "replace" | "append";
  env?: NodeJS.ProcessEnv;
  /** Injected in tests. */
  spawn?: SpawnFn;
  /** Grace period between SIGTERM and SIGKILL. */
  killGraceMs?: number;
}

export const DEFAULT_MODELS: Record<ModelTier, string> = { fast: "haiku", standard: "sonnet", deep: "opus" };

/**
 * The exact command line for one run. Pure, so tests can assert on it. The
 * prompt itself goes over stdin, never argv.
 *
 * Layers of tool restriction, each enough on its own for built-in tools:
 *  1. `--tools` offers the model only the allowed built-ins ("" = none).
 *  2. `--allowedTools` pre-approves exactly the allowlist; `--permission-mode dontAsk`
 *     denies anything else instead of prompting.
 *  3. `--disallowedTools` names every forbidden tool explicitly.
 *  4. `--strict-mcp-config` loads only the connectors we pass.
 *  5. `--setting-sources ""` ignores user/project settings (their hooks and allow rules).
 */
export function buildClaudeArgs(req: RunRequest, opts: ClaudeCodeRunnerOptions = {}): string[] {
  const models = opts.models ?? DEFAULT_MODELS;
  const builtins = req.allowedTools.filter((t) => (SAFE_BUILTIN_TOOLS as readonly string[]).includes(t));
  const args = [
    "-p",
    "--output-format",
    "stream-json",
    "--verbose",
    "--no-session-persistence",
    "--setting-sources",
    "",
    "--model",
    models[req.modelTier],
    "--max-turns",
    String(req.maxTurns),
    "--tools",
    builtins.join(","),
    "--permission-mode",
    "dontAsk",
    "--disallowedTools",
    FORBIDDEN_TOOLS.join(","),
  ];
  if (req.allowedTools.length > 0) args.push("--allowedTools", req.allowedTools.join(","));
  if (opts.strictMcp ?? true) args.push("--strict-mcp-config");
  if (opts.mcpConfig) args.push("--mcp-config", opts.mcpConfig);
  if (opts.settings) args.push("--settings", opts.settings);
  if (req.systemPrompt) {
    args.push((opts.systemPromptMode ?? "replace") === "replace" ? "--system-prompt" : "--append-system-prompt", req.systemPrompt);
  }
  return args;
}

/**
 * Default backend: one headless `claude -p` process per run, on the user's own
 * login. Refuses unsafe allowlists before anything is spawned (hard rule 1).
 */
export class ClaudeCodeRunner implements AgentRunner {
  readonly name = "claude-code";
  private readonly opts: ClaudeCodeRunnerOptions;
  private readonly procs = new Map<string, { child: ChildProcess; cancel: () => void }>();

  constructor(opts: ClaudeCodeRunnerOptions = {}) {
    this.opts = opts;
  }

  async run(req: RunRequest, onEvent: (e: RunEvent) => void): Promise<RunResult> {
    // Throws ToolPolicyError: nothing below this line runs for a bad allowlist.
    assertAllowlistSafe(req.allowedTools);

    const args = buildClaudeArgs(req, this.opts);
    const cwd = await mkdtemp(join(tmpdir(), "tilth-run-"));
    const spawn = this.opts.spawn ?? nodeSpawn;
    const parser = new ClaudeStreamParser(req.runId, req.allowedTools, onEvent);
    let ended: RunStatus | null = null;

    try {
      const child = spawn(this.opts.command ?? "claude", args, {
        cwd,
        env: this.opts.env ?? process.env,
        stdio: ["pipe", "pipe", "pipe"],
      });

      const kill = (why: RunStatus) => {
        if (ended) return;
        ended = why;
        child.kill("SIGTERM");
        setTimeout(() => child.exitCode === null && child.kill("SIGKILL"), this.opts.killGraceMs ?? 3000).unref();
      };
      this.procs.set(req.runId, { child, cancel: () => kill("cancelled") });
      const timer = setTimeout(() => kill("timeout"), req.timeoutMs);

      let stderr = "";
      child.stderr?.on("data", (d: Buffer) => {
        if (stderr.length < 8000) stderr += d.toString();
      });
      const lines = createInterface({ input: child.stdout! });
      lines.on("line", (l) => parser.line(l));

      child.stdin?.on("error", () => {});
      child.stdin?.end(req.userPrompt);

      onEvent({ type: "run.started", runId: req.runId, backend: this.name, model: this.opts.models?.[req.modelTier] ?? DEFAULT_MODELS[req.modelTier], tools: [...req.allowedTools] });

      const exit = await new Promise<{ code: number | null; error?: Error }>((resolve) => {
        child.once("error", (error) => resolve({ code: null, error }));
        child.once("close", (code) => resolve({ code }));
      });
      clearTimeout(timer);
      await new Promise((r) => setImmediate(r));

      let result: RunResult;
      if (ended) {
        // A killed process prints no result line; keep what its messages reported.
        result = { status: ended, text: parser.partialText, usage: parser.result?.usage ?? parser.usageSoFar, toolCalls: parser.toolCalls };
        if (ended === "timeout") result.errorDetail = `Timed out after ${req.timeoutMs} ms`;
      } else if (parser.result) {
        result = parser.result;
      } else {
        result = {
          status: "error",
          text: parser.partialText,
          usage: parser.usageSoFar,
          toolCalls: parser.toolCalls,
          errorDetail: exit.error
            ? `Could not start ${this.opts.command ?? "claude"}: ${exit.error.message}`
            : `claude exited with code ${exit.code} and no result. ${stderr.trim() || parser.junk.join(" ")}`.trim(),
        };
      }
      onEvent({ type: "run.finished", runId: req.runId, status: result.status });
      return result;
    } finally {
      this.procs.delete(req.runId);
      await rm(cwd, { recursive: true, force: true });
    }
  }

  async cancel(runId: string): Promise<void> {
    this.procs.get(runId)?.cancel();
  }
}
