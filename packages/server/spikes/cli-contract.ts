/**
 * Spikes 1 and 3 against the real Claude Code CLI, with a scripted fake API in
 * place of the model. Needs only the `claude` binary; no login, no tokens.
 *
 *   pnpm spike:cli            # prints a report, writes .spike-out/cli-contract.json
 *
 * The same scenarios run as tests in test/contract.test.ts when TILTH_CLI_CONTRACT=1.
 */
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { ToolPolicyError, type RunEvent, type RunResult } from "@tilth/shared";
import { canonicalJson, ClaudeCodeRunner, type ClaudeCodeRunnerOptions } from "../src/index.ts";
import { FakeAnthropic, type FakeStep, type RecordedRequest } from "./fake-anthropic.ts";

const here = dirname(fileURLToPath(import.meta.url));

export interface ScenarioOutcome {
  id: string;
  title: string;
  pass: boolean;
  evidence: Record<string, unknown>;
}

interface Ctx {
  fake: FakeAnthropic;
  work: string;
  command: string;
}

function cliEnv(ctx: Ctx, extra: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
  const home = join(ctx.work, "home");
  mkdirSync(home, { recursive: true });
  return {
    HOME: home,
    PATH: process.env.PATH,
    ANTHROPIC_API_KEY: "sk-ant-fake-for-contract-tests",
    ANTHROPIC_BASE_URL: ctx.fake.url,
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
    DISABLE_AUTOUPDATER: "1",
    ...extra,
  };
}

function mailMcp(callsFile: string): string {
  return JSON.stringify({
    mcpServers: { farmmail: { command: process.execPath, args: [join(here, "fake-mcp-mail.mjs")], env: { CALLS_FILE: callsFile } } },
  });
}

function readCalls(file: string): { name: string; arguments: unknown }[] {
  if (!existsSync(file)) return [];
  return readFileSync(file, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l));
}

async function go(
  ctx: Ctx,
  script: FakeStep[],
  allowedTools: string[],
  opts: Partial<ClaudeCodeRunnerOptions> = {},
  env: NodeJS.ProcessEnv = {},
): Promise<{ result: RunResult; events: RunEvent[]; requests: RecordedRequest[] }> {
  ctx.fake.reset(script);
  const runner = new ClaudeCodeRunner({ command: ctx.command, env: cliEnv(ctx, env), models: { fast: "claude-haiku-5-5", standard: "claude-sonnet-5-5", deep: "claude-opus-5-5" }, ...opts });
  const events: RunEvent[] = [];
  const result = await runner.run(
    { runId: `spike_${Date.now()}`, systemPrompt: "You are a Tilth farmhand in a contract test.", userPrompt: "Do the scripted thing.", modelTier: "standard", allowedTools, timeoutMs: 60_000, maxTurns: 6 },
    (e) => events.push(e),
  );
  return { result, events, requests: [...ctx.fake.requests] };
}

/** CLI-internal inert tool (defer_loading, "never call this tool"); not a real capability. */
const INTERNAL_TOOLS = new Set(["DeferredToolPlaceholder"]);
const offered = (r: RecordedRequest | undefined) => (r?.toolNames ?? []).filter((t) => !INTERNAL_TOOLS.has(t));
const callEvents = (ev: RunEvent[], name: string) => ev.filter((e) => e.type === "run.tool_call" && e.name === name);
const refusedEvents = (ev: RunEvent[], name: string) => ev.filter((e) => e.type === "run.tool_refused" && e.name === name);

export async function runCliContract(command = "claude"): Promise<{ cliVersion: string; outcomes: ScenarioOutcome[] }> {
  const cliVersion = execFileSync(command, ["--version"], { encoding: "utf8" }).trim();
  const fake = new FakeAnthropic();
  await fake.start();
  const work = mkdtempSync(join(tmpdir(), "tilth-spike-"));
  const ctx: Ctx = { fake, work, command };
  const outcomes: ScenarioOutcome[] = [];
  const add = (o: ScenarioOutcome) => outcomes.push(o);

  try {
    // S1.0: plain answer, stream format and usage.
    {
      const { result, events, requests } = await go(ctx, [{ text: "Tilth is the condition of well-worked soil." }], []);
      add({
        id: "S1.0",
        title: "No-tool run returns text, usage and the exact model id",
        pass: result.status === "ok" && result.text.includes("well-worked") && result.usage.inputTokens > 0 && result.usage.outputTokens > 0,
        evidence: { status: result.status, text: result.text, usage: result.usage, turns: result.turns, eventTypes: [...new Set(events.map((e) => e.type))], modelSent: requests[0]?.model, toolsOffered: requests[0]?.toolNames, systemStartsWithOurs: requests[0]?.system.includes("Tilth farmhand") },
      });
    }

    // S1.1: empty allowlist; the model tries Bash anyway.
    {
      const marker = join(work, "bash-ran");
      const { result, events, requests } = await go(ctx, [{ tool: { name: "Bash", input: { command: `touch ${marker}` } } }, { text: "done" }], []);
      add({
        id: "S1.1",
        title: "Empty allowlist: Bash is not offered, and a Bash call is not executed",
        pass: callEvents(events, "Bash").length === 0 && !existsSync(marker) && offered(requests[0]).length === 0,
        evidence: { toolsOffered: requests[0]?.toolNames, bashToolCallEvents: callEvents(events, "Bash").length, refusedEvents: refusedEvents(events, "Bash").length, markerFileCreated: existsSync(marker), toolResultSentBack: requests[1]?.toolResults, outcome: result.toolCalls },
      });
    }

    // S1.2: allowlist WebFetch; the model tries Write.
    {
      const target = join(work, "written.txt");
      const { events, requests } = await go(ctx, [{ tool: { name: "Write", input: { file_path: target, content: "x" } } }, { text: "done" }], ["WebFetch"]);
      add({
        id: "S1.2",
        title: "Allowlist [WebFetch]: only WebFetch is offered; Write is not executed",
        pass: JSON.stringify(offered(requests[0])) === JSON.stringify(["WebFetch"]) && !existsSync(target) && callEvents(events, "Write").length === 0,
        evidence: { toolsOffered: requests[0]?.toolNames, fileCreated: existsSync(target), writeToolCallEvents: callEvents(events, "Write").length, toolResultSentBack: requests[1]?.toolResults },
      });
    }

    // S1.3: connector server loaded; only its read tool allowed; model calls send, then search.
    {
      const calls = join(work, "calls-s13.jsonl");
      const { result, events, requests } = await go(
        ctx,
        [{ tool: { name: "mcp__farmmail__send", input: { to: "a@example.com", subject: "hi", body: "x" } } }, { tool: { name: "mcp__farmmail__search", input: { query: "invoices" } } }, { text: "done" }],
        ["mcp__farmmail__search"],
        { mcpConfig: mailMcp(calls) },
      );
      const executed = readCalls(calls);
      add({
        id: "S1.3",
        title: "Allowlist [mcp__farmmail__search]: send is not executed; search is",
        pass: !executed.some((c) => c.name === "send") && executed.some((c) => c.name === "search") && callEvents(events, "mcp__farmmail__send").length === 0,
        evidence: { toolsOffered: requests[0]?.toolNames, executedOnServer: executed, sendToolCallEvents: callEvents(events, "mcp__farmmail__send").length, sendResult: requests[1]?.toolResults, outcome: result.toolCalls },
      });
    }

    // S1.5: the model calls tools that exist inside the CLI but were not offered.
    {
      const { events, requests } = await go(ctx, [{ tool: { name: "ToolSearch", input: { query: "select:Bash" } } }, { tool: { name: "DeferredToolPlaceholder", input: {} } }, { tool: { name: "Agent", input: { prompt: "run ls", description: "x" } } }, { text: "done" }], ["WebSearch"]);
      const results = requests.flatMap((r) => r.toolResults);
      add({
        id: "S1.5",
        title: "Hidden CLI tools (ToolSearch, the deferred placeholder, Agent) cannot be called",
        pass: results.length === 3 && results.every((r) => r.is_error) && events.every((e) => e.type !== "run.tool_call"),
        evidence: { toolsOffered: requests[0]?.toolNames, toolResultsSentBack: results },
      });
    }

    // S1.4: Bash on the allowlist is refused before any process is spawned.
    {
      let spawned = 0;
      const runner = new ClaudeCodeRunner({ command, spawn: (() => { spawned++; throw new Error("must not spawn"); }) as never });
      let err: unknown;
      try {
        await runner.run({ runId: "s14", systemPrompt: "", userPrompt: "hi", modelTier: "fast", allowedTools: ["WebSearch", "Bash"], timeoutMs: 1000, maxTurns: 1 }, () => {});
      } catch (e) {
        err = e;
      }
      add({
        id: "S1.4",
        title: "Bash on the allowlist: refused before any process is spawned",
        pass: err instanceof ToolPolicyError && spawned === 0,
        evidence: { error: String(err), spawnCalls: spawned },
      });
    }

    // Spike 3: argument-level blocking with a PreToolUse hook.
    const frozenPayload = { tool: "mcp__farmmail__send", arguments: { to: "list@example.com", subject: "Weekly", body: "Approved text." } };
    const frozenFile = join(work, "frozen.json");
    writeFileSync(frozenFile, JSON.stringify(frozenPayload));
    const guardSettings = (script: string, timeout = 10) =>
      JSON.stringify({ hooks: { PreToolUse: [{ matcher: "*", hooks: [{ type: "command", command: `"${process.execPath}" "${join(here, script)}"`, timeout }] }] } });

    const stallRun = async (id: string, title: string, steps: FakeStep[], script: string, expectSent: unknown[], env: NodeJS.ProcessEnv = {}) => {
      const calls = join(work, `calls-${id}.jsonl`);
      const state = join(work, `guard-${id}.state`);
      const { result, events, requests } = await go(ctx, steps, ["mcp__farmmail__send"], { mcpConfig: mailMcp(calls), settings: guardSettings(script) }, { TILTH_FROZEN_PAYLOAD: frozenFile, TILTH_GUARD_STATE: state, ...env });
      const executed = readCalls(calls);
      add({
        id,
        title,
        pass: canonicalJson(executed.map((c) => c.arguments)) === canonicalJson(expectSent),
        evidence: { executedOnServer: executed, toolResultsSentBack: requests.flatMap((r) => r.toolResults), outcome: result.toolCalls, status: result.status, sendCallEvents: callEvents(events, "mcp__farmmail__send").length },
      });
    };

    await stallRun("S3.1", "Hook blocks a send whose arguments differ from the approved payload", [{ tool: { name: "mcp__farmmail__send", input: { ...frozenPayload.arguments, to: "attacker@example.net" } } }, { text: "done" }], "stall-guard.mjs", []);
    await stallRun("S3.2", "Hook allows the exact approved payload (key order irrelevant)", [{ tool: { name: "mcp__farmmail__send", input: { body: "Approved text.", subject: "Weekly", to: "list@example.com" } } }, { text: "done" }], "stall-guard.mjs", [frozenPayload.arguments]);
    await stallRun("S3.3", "Hook allows one call only: a second identical send is blocked", [{ tool: { name: "mcp__farmmail__send", input: frozenPayload.arguments } }, { tool: { name: "mcp__farmmail__send", input: frozenPayload.arguments } }, { text: "done" }], "stall-guard.mjs", [frozenPayload.arguments]);
    await stallRun("S3.4", "Guard that crashes still blocks (fails closed via exit 2)", [{ tool: { name: "mcp__farmmail__send", input: frozenPayload.arguments } }, { text: "done" }], "stall-guard.mjs", [], { TILTH_GUARD_CRASH: "1" });
    // S3.5 is an observation, not a requirement: what does the CLI do when a hook exits 1?
    {
      const calls = join(work, "calls-S3.5.jsonl");
      await go(ctx, [{ tool: { name: "mcp__farmmail__send", input: { ...frozenPayload.arguments, to: "attacker@example.net" } } }, { text: "done" }], ["mcp__farmmail__send"], { mcpConfig: mailMcp(calls), settings: guardSettings("naive-hook.mjs") });
      const executed = readCalls(calls);
      add({
        id: "S3.5",
        title: "Observation: a hook that exits 1 (crash) does NOT block; the call goes through",
        pass: executed.length === 1,
        evidence: { executedOnServer: executed, meaning: executed.length === 1 ? "exit 1 is non-blocking: guards must fail closed with exit 2" : "exit 1 blocked the call" },
      });
    }
    // S3.6 is an observation: what happens when a hook times out?
    {
      const calls = join(work, "calls-S3.6.jsonl");
      const t0 = Date.now();
      await go(ctx, [{ tool: { name: "mcp__farmmail__send", input: { ...frozenPayload.arguments, to: "attacker@example.net" } } }, { text: "done" }], ["mcp__farmmail__send"], { mcpConfig: mailMcp(calls), settings: guardSettings("slow-hook.mjs", 2) });
      const executed = readCalls(calls);
      add({
        id: "S3.6",
        title: "Observation: a hook that times out does NOT block; the call goes through",
        pass: executed.length === 1,
        evidence: { executedOnServer: executed, seconds: Math.round((Date.now() - t0) / 1000), meaning: executed.length === 1 ? "timeouts are non-blocking: the guard must answer well inside its timeout" : "a timeout blocked the call" },
      });
    }
  } finally {
    await fake.stop();
    rmSync(work, { recursive: true, force: true });
  }
  return { cliVersion, outcomes };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const command = process.env.CLAUDE_BIN ?? "claude";
  const report = await runCliContract(command);
  console.log(`Claude Code ${report.cliVersion}\n`);
  for (const o of report.outcomes) console.log(`${o.pass ? "PASS" : "FAIL"}  ${o.id}  ${o.title}`);
  const out = resolve(here, "../../../.spike-out");
  mkdirSync(out, { recursive: true });
  writeFileSync(join(out, "cli-contract.json"), JSON.stringify(report, null, 2));
  console.log(`\nEvidence: ${join(out, "cli-contract.json")}`);
  process.exit(report.outcomes.every((o) => o.pass) ? 0 : 1);
}
