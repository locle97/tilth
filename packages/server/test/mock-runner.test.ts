import { describe, expect, it } from "vitest";
import { ToolPolicyError, type RunEvent } from "@tilth/shared";
import { MockRunner } from "../src/index.ts";
import { req } from "./helpers.ts";

describe("MockRunner", () => {
  it("is deterministic and records calls", async () => {
    const a = new MockRunner({ script: [{ text: "one" }, { text: "two" }] });
    const ev: RunEvent[] = [];
    const r1 = await a.run(req({ runId: "a" }), (e) => ev.push(e));
    const r2 = await a.run(req({ runId: "b" }), () => {});
    const r3 = await a.run(req({ runId: "c" }), () => {});
    expect([r1.text, r2.text, r3.text]).toEqual(["one", "two", "two"]);
    expect(a.calls.map((c) => c.runId)).toEqual(["a", "b", "c"]);
    expect(ev.map((e) => e.type)).toEqual(["run.started", "run.text", "run.usage", "run.finished"]);
  });

  it("scripts review scores, failures and usage", async () => {
    const m = new MockRunner({
      responder: (_r, i) => (i === 0 ? { review: { score: 2, verdict: "revise" } } : { status: "error", errorDetail: "boom", usage: { inputTokens: 7, outputTokens: 3 } }),
    });
    const r1 = await m.run(req(), () => {});
    expect(JSON.parse(r1.text.split("\n\n").pop()!)).toMatchObject({ score: 2, verdict: "revise" });
    const r2 = await m.run(req(), () => {});
    expect(r2).toMatchObject({ status: "error", errorDetail: "boom", usage: { inputTokens: 7, outputTokens: 3 } });
  });

  it("emits tool calls only for allowed tools", async () => {
    const m = new MockRunner({ script: [{ toolCalls: [{ name: "WebSearch", input: { q: "x" } }, { name: "mcp__mail__send", input: {} }] }] });
    const ev: RunEvent[] = [];
    const r = await m.run(req({ allowedTools: ["WebSearch"] }), (e) => ev.push(e));
    expect(ev.filter((e) => e.type === "run.tool_call").map((e) => (e as { name: string }).name)).toEqual(["WebSearch"]);
    expect(ev.some((e) => e.type === "run.tool_refused")).toBe(true);
    expect(r.toolCalls.map((c) => c.outcome)).toEqual(["ok", "refused"]);
  });

  it("times out and cancels", async () => {
    const m = new MockRunner({ script: [{ delayMs: 50 }] });
    expect((await m.run(req({ timeoutMs: 10 }), () => {})).status).toBe("timeout");
    const p = m.run(req({ runId: "slow", timeoutMs: 5000 }), () => {});
    await m.cancel("slow");
    expect((await p).status).toBe("cancelled");
  });

  it("refuses Bash like the real runner", async () => {
    await expect(new MockRunner().run(req({ allowedTools: ["Bash"] }), () => {})).rejects.toBeInstanceOf(ToolPolicyError);
  });
});
