/**
 * M0 demo: one real farmhand answers one question with web search, through
 * ClaudeCodeRunner, and prints the text, token usage and tool calls.
 *
 *   pnpm demo "What is crop rotation and why does it help soil?"
 *   pnpm demo --mock "anything"          # no CLI, no tokens
 *   pnpm demo --tier fast --no-web "..." # cheaper, no tools
 *
 * Needs the Claude Code CLI installed and logged in (`claude` then /login).
 */
import { parseArgs } from "node:util";
import type { AgentRunner, ModelTier, RunEvent } from "@tilth/shared";
import { ClaudeCodeRunner, MockRunner } from "../src/index.ts";

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    mock: { type: "boolean", default: false },
    tier: { type: "string", default: "standard" },
    "no-web": { type: "boolean", default: false },
    timeout: { type: "string", default: "180" },
    claude: { type: "string" },
  },
});

const question = positionals.join(" ") || "What does the word 'tilth' mean in farming, and where does it come from? Cite one source.";
const tools = values["no-web"] ? [] : ["WebSearch"];

const wren = `You are Wren, the researcher on a small farm of AI helpers called Tilth.
You answer questions with short, sourced briefs.

## Standing rules
- Prefer primary sources; mark anything from a single source as unconfirmed.
- Keep answers under 200 words.
- End with a "Sources" list of URLs you actually used.`;

const runner: AgentRunner = values.mock
  ? new MockRunner({ script: [{ text: `(mock) Wren would answer: ${question}`, delayMs: 300, toolCalls: tools.map((name) => ({ name, input: { query: question } })) }] })
  : new ClaudeCodeRunner(values.claude ? { command: values.claude } : {});

const started = Date.now();
const dim = (s: string) => `\x1b[2m${s}\x1b[0m`;
const onEvent = (e: RunEvent) => {
  const t = dim(`[${((Date.now() - started) / 1000).toFixed(1)}s]`);
  if (e.type === "run.started") console.log(`${t} ${e.backend} started (model ${e.model}, tools: ${e.tools.join(", ") || "none"})`);
  if (e.type === "run.tool_call") console.log(`${t} tool call: ${e.name} ${dim(JSON.stringify(e.input).slice(0, 120))}`);
  if (e.type === "run.tool_refused") console.log(`${t} tool REFUSED: ${e.name} (${e.reason})`);
  if (e.type === "run.usage") console.log(`${t} usage: ${e.usage.inputTokens} in / ${e.usage.outputTokens} out`);
};

console.log(`Question: ${question}\n`);
const result = await runner.run(
  {
    runId: `demo_${Date.now()}`,
    systemPrompt: wren,
    userPrompt: question,
    modelTier: values.tier as ModelTier,
    allowedTools: tools,
    timeoutMs: Number(values.timeout) * 1000,
    maxTurns: 12,
  },
  onEvent,
);

const u = result.usage;
const bucketsIn = u.inputTokens + (u.cacheReadTokens ?? 0) + (u.cacheWriteTokens ?? 0);
console.log(`\n--- ${result.status.toUpperCase()} in ${((Date.now() - started) / 1000).toFixed(1)}s ---\n`);
console.log(result.text || dim("(no text)"));
if (result.errorDetail) console.log(`\nError: ${result.errorDetail}`);
console.log(`\nTokens: ${u.inputTokens} input, ${u.outputTokens} output, ${u.cacheReadTokens ?? 0} cache read, ${u.cacheWriteTokens ?? 0} cache write`);
console.log(`Buckets (design §8.7, ${values.tier} tier, before tier weight): ${((bucketsIn + 5 * u.outputTokens) / 10_000).toFixed(2)}`);
console.log(`Tool calls: ${result.toolCalls.length ? result.toolCalls.map((c) => `${c.name} (${c.outcome})`).join(", ") : "none"}`);
process.exit(result.status === "ok" ? 0 : 1);
