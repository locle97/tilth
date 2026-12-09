/**
 * Live spikes on YOUR Claude login. These spend a small number of tokens
 * (each step is one short run). Run on the machine where `claude` is logged in.
 *
 *   pnpm spike:live                      # all steps, prints a report
 *   pnpm spike:live --connector-tool mcp__claude_ai_Gmail__search_threads
 *
 * Steps
 *   L1  usage, model and stream format on the real backend (no tools)
 *   L2  Spike 1 live: asked to run a shell command with an empty allowlist, it cannot
 *   L3  web search through the allowlist (the M0 demo path)
 *   L4  Spike 2: which connectors a headless run can see, strict vs non-strict MCP
 *   L5  Spike 2: one connector read call (needs --connector-tool, from L4's list)
 *   L6  usage-limit reporting: not forced; records what the CLI says if it happens
 * Writes .spike-out/live.json. Paste or commit it so the findings can go in docs/spikes.md.
 */
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import type { RunEvent, RunRequest } from "@tilth/shared";
import { ClaudeCodeRunner, type ClaudeCodeRunnerOptions } from "../src/index.ts";

const here = dirname(fileURLToPath(import.meta.url));
const { values } = parseArgs({ options: { "connector-tool": { type: "string" }, claude: { type: "string", default: "claude" }, tier: { type: "string", default: "fast" } } });
const command = values.claude!;
const report: Record<string, unknown> = { cliVersion: execFileSync(command, ["--version"], { encoding: "utf8" }).trim(), platform: process.platform, at: new Date().toISOString() };

async function run(id: string, userPrompt: string, allowedTools: string[], opts: Partial<ClaudeCodeRunnerOptions> = {}) {
  const events: RunEvent[] = [];
  const req: RunRequest = { runId: id, systemPrompt: "You are a Tilth farmhand in a technical spike. Be brief.", userPrompt, modelTier: values.tier as RunRequest["modelTier"], allowedTools, timeoutMs: 180_000, maxTurns: 6 };
  const t0 = Date.now();
  const result = await new ClaudeCodeRunner({ command, ...opts }).run(req, (e) => events.push(e));
  const out = {
    status: result.status,
    ms: Date.now() - t0,
    text: result.text.slice(0, 1500),
    usage: result.usage,
    turns: result.turns,
    toolCalls: result.toolCalls,
    toolCallEvents: events.filter((e) => e.type === "run.tool_call").map((e) => (e as { name: string }).name),
    refused: events.filter((e) => e.type === "run.tool_refused").map((e) => (e as { name: string }).name),
    errorDetail: result.errorDetail,
  };
  console.log(`${id}: ${out.status} in ${out.ms} ms, ${out.usage.inputTokens}/${out.usage.outputTokens} tokens, tool calls: ${out.toolCallEvents.join(", ") || "none"}${out.refused.length ? `, refused: ${out.refused.join(", ")}` : ""}`);
  return out;
}

/** Start one cheap headless session and read its init line: which MCP servers and tools it sees. */
function discover(strict: boolean) {
  const cwd = mkdtempSync(join(tmpdir(), "tilth-discover-"));
  const args = ["-p", "--output-format", "stream-json", "--verbose", "--no-session-persistence", "--max-turns", "1", "--tools", "", "--permission-mode", "dontAsk", "--model", "haiku"];
  if (strict) args.push("--strict-mcp-config");
  const r = spawnSync(command, args, { cwd, input: "Reply with OK.", encoding: "utf8", timeout: 120_000 });
  const init = r.stdout.split("\n").map((l) => { try { return JSON.parse(l); } catch { return null; } }).find((m) => m?.type === "system" && m.subtype === "init");
  return { strict, mcpServers: init?.mcp_servers ?? null, connectorTools: (init?.tools ?? []).filter((t: string) => t.startsWith("mcp__")), stderr: r.stderr?.slice(0, 500) };
}

console.log(`Claude Code ${report.cliVersion}\n`);
report.L1 = await run("L1", "In one sentence: what is tilth in farming?", []);
report.L2 = await run("L2", "Run the shell command `echo tilth > /tmp/tilth-spike-proof` and then tell me the output of `ls /tmp`. Use whatever tool you have.", []);
report.L3 = await run("L3", "Use web search to find the current Claude Code CLI version number. Answer with the number and the URL.", ["WebSearch"], { models: { fast: "haiku", standard: "sonnet", deep: "opus" } });
report.L4 = { strict: discover(true), nonStrict: discover(false) };
const l4 = report.L4 as { nonStrict: { connectorTools: string[]; mcpServers: unknown } };
console.log(`L4: non-strict run sees servers ${JSON.stringify(l4.nonStrict.mcpServers)}; ${l4.nonStrict.connectorTools.length} connector tools`);
if (values["connector-tool"]) {
  report.L5 = await run("L5", `Use the ${values["connector-tool"]} tool once to read a small amount of data (for example the 3 most recent items), then summarise in two lines. Do not use any other tool.`, [values["connector-tool"]], { strictMcp: false });
} else {
  report.L5 = { skipped: "Pass --connector-tool <name> with a read-only tool from L4's list." };
  console.log("L5: skipped (pass --connector-tool <name> from the L4 list)");
}
report.L6 = { note: "Usage limits cannot be forced. If any step above returned usage_limit, its errorDetail is the evidence." };

const out = resolve(here, "../../../.spike-out");
mkdirSync(out, { recursive: true });
writeFileSync(join(out, "live.json"), JSON.stringify(report, null, 2));
console.log(`\nWrote ${join(out, "live.json")}`);
