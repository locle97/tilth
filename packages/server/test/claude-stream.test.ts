import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { RunEvent } from "@tilth/shared";
import { ClaudeStreamParser, detectUsageLimit } from "../src/index.ts";

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), "utf8").split("\n");

describe("ClaudeStreamParser on recorded CLI output", () => {
  it("parses a run with one allowed and one denied connector call", () => {
    const ev: RunEvent[] = [];
    const p = new ClaudeStreamParser("r1", ["mcp__farmmail__search"], (e) => ev.push(e));
    fixture("tool-run.jsonl").forEach((l) => p.line(l));
    const r = p.result!;
    expect(r.status).toBe("ok");
    expect(r.text).toBe("Found 3 invoices.");
    expect(r.usage.inputTokens).toBeGreaterThan(0);
    expect(r.usage.outputTokens).toBeGreaterThan(0);
    expect(r.turns).toBe(3);
    expect(r.toolCalls.map((c) => [c.name, c.outcome])).toEqual([
      ["mcp__farmmail__search", "ok"],
      ["mcp__farmmail__send", "refused"],
    ]);
    // The denied tool never produces a tool_call event.
    expect(ev.filter((e) => e.type === "run.tool_call").map((e) => (e as { name: string }).name)).toEqual(["mcp__farmmail__search"]);
    expect(ev.some((e) => e.type === "run.tool_refused" && e.name === "mcp__farmmail__send")).toBe(true);
    expect(p.model).toBe("claude-sonnet-5-5");
  });

  it("reports an auth failure as an error with detail", () => {
    const p = new ClaudeStreamParser("r2", [], () => {});
    fixture("auth-error.jsonl").forEach((l) => p.line(l));
    expect(p.result?.status).toBe("error");
    expect(p.result?.errorDetail).toMatch(/Authentication error/);
  });

  it("ignores junk lines and unknown types", () => {
    const p = new ClaudeStreamParser("r3", [], () => {});
    p.line("not json");
    p.line(JSON.stringify({ type: "rate_limit_event" }));
    expect(p.result).toBeNull();
    expect(p.junk).toEqual(["not json"]);
  });

  it("maps a server-side web_search to WebSearch", () => {
    const ev: RunEvent[] = [];
    const p = new ClaudeStreamParser("r4", ["WebSearch"], (e) => ev.push(e));
    p.line(JSON.stringify({ type: "assistant", message: { content: [{ type: "server_tool_use", id: "s1", name: "web_search", input: { query: "tilth" } }] } }));
    expect(ev[0]).toMatchObject({ type: "run.tool_call", name: "WebSearch" });
  });
});

describe("detectUsageLimit", () => {
  it("reads the reset time from the pipe format", () => {
    expect(detectUsageLimit({}, "Claude AI usage limit reached|1765260000")).toEqual({ resetsAt: new Date(1765260000 * 1000).toISOString() });
  });
  it("recognises plain wording and ignores other errors", () => {
    expect(detectUsageLimit({}, "You've hit your limit · resets 3pm")).toEqual({});
    expect(detectUsageLimit({}, "Authentication error")).toBeNull();
  });
  it("turns a usage-limit result into status usage_limit", () => {
    const p = new ClaudeStreamParser("r5", [], () => {});
    p.line(JSON.stringify({ type: "result", subtype: "success", is_error: true, result: "Claude AI usage limit reached|1765260000", usage: {} }));
    expect(p.result).toMatchObject({ status: "usage_limit", resetsAt: new Date(1765260000 * 1000).toISOString() });
  });
});

describe("usage of a run that never finishes", () => {
  it("adds up the assistant messages' usage, counting each message once", () => {
    const ev: RunEvent[] = [];
    const p = new ClaudeStreamParser("r6", [], (e) => ev.push(e));
    const msg = (id: string, out: number) =>
      JSON.stringify({ type: "assistant", message: { id, content: [{ type: "text", text: "..." }], usage: { input_tokens: 3, output_tokens: out, cache_creation_input_tokens: 2000, cache_read_input_tokens: 500 } } });
    p.line(msg("m1", 10));
    p.line(msg("m1", 40)); // same message, a later block: last report wins
    p.line(msg("m2", 25));
    expect(p.result).toBeNull();
    expect(p.usageSoFar).toEqual({ inputTokens: 6, outputTokens: 65, cacheWriteTokens: 4000, cacheReadTokens: 1000 });
    const usage = ev.filter((e) => e.type === "run.usage");
    expect(usage).toHaveLength(3);
    expect(usage[2]).toMatchObject({ usage: { outputTokens: 65 } });
  });
});
