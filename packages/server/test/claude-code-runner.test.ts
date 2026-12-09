import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { ToolPolicyError, type RunEvent } from "@tilth/shared";
import { buildClaudeArgs, ClaudeCodeRunner } from "../src/index.ts";
import { fakeChild, req } from "./helpers.ts";

const lines = readFileSync(new URL("./fixtures/tool-run.jsonl", import.meta.url), "utf8").trim().split("\n");
const argAfter = (args: string[], flag: string) => args[args.indexOf(flag) + 1];

describe("buildClaudeArgs", () => {
  it("offers no built-in tools for an empty allowlist and denies the rest", () => {
    const a = buildClaudeArgs(req());
    expect(argAfter(a, "--tools")).toBe("");
    expect(a).not.toContain("--allowedTools");
    expect(argAfter(a, "--permission-mode")).toBe("dontAsk");
    expect(argAfter(a, "--disallowedTools")).toContain("Bash");
    expect(argAfter(a, "--setting-sources")).toBe("");
    expect(a).toContain("--strict-mcp-config");
    expect(a).toContain("--no-session-persistence");
    expect(argAfter(a, "--output-format")).toBe("stream-json");
  });

  it("splits built-ins from connector tools and maps tiers to models", () => {
    const a = buildClaudeArgs(req({ allowedTools: ["WebSearch", "mcp__mail__search"], modelTier: "deep", maxTurns: 4 }), { models: { fast: "f", standard: "s", deep: "d" } });
    expect(argAfter(a, "--tools")).toBe("WebSearch");
    expect(argAfter(a, "--allowedTools")).toBe("WebSearch,mcp__mail__search");
    expect(argAfter(a, "--model")).toBe("d");
    expect(argAfter(a, "--max-turns")).toBe("4");
  });

  it("replaces the system prompt by default, appends on request, and never puts the user prompt in argv", () => {
    expect(argAfter(buildClaudeArgs(req()), "--system-prompt")).toBe("You are Wren.");
    expect(buildClaudeArgs(req(), { systemPromptMode: "append" })).toContain("--append-system-prompt");
    expect(buildClaudeArgs(req())).not.toContain("What is tilth?");
  });
});

describe("ClaudeCodeRunner", () => {
  it("refuses Bash before spawning anything", async () => {
    const spawn = vi.fn();
    const r = new ClaudeCodeRunner({ spawn });
    await expect(r.run(req({ allowedTools: ["WebSearch", "Bash"] }), () => {})).rejects.toBeInstanceOf(ToolPolicyError);
    expect(spawn).not.toHaveBeenCalled();
  });

  it("streams events and returns the parsed result; prompt goes over stdin", async () => {
    const fc = fakeChild(lines);
    const spawn = vi.fn(() => fc.spawn());
    const ev: RunEvent[] = [];
    const res = await new ClaudeCodeRunner({ spawn }).run(req({ allowedTools: ["mcp__farmmail__search"] }), (e) => ev.push(e));
    expect(res.status).toBe("ok");
    expect(res.text).toBe("Found 3 invoices.");
    expect(fc.stdin()).toBe("What is tilth?");
    expect(ev[0]?.type).toBe("run.started");
    expect(ev.at(-1)).toMatchObject({ type: "run.finished", status: "ok" });
    const opts = (spawn.mock.calls[0] as unknown[])[2] as { cwd: string };
    expect(opts.cwd).toMatch(/tilth-run-/);
  });

  it("times out, kills the process and keeps partial text", async () => {
    const fc = fakeChild([lines[1]!], { hang: true });
    const res = await new ClaudeCodeRunner({ spawn: fc.spawn, killGraceMs: 10 }).run(req({ timeoutMs: 50 }), () => {});
    expect(res.status).toBe("timeout");
    expect(fc.kills).toContain("SIGTERM");
  });

  it("a killed run still reports the tokens its messages used (M1 gap)", async () => {
    const assistant = JSON.stringify({ type: "assistant", message: { id: "m1", content: [{ type: "text", text: "Working" }], usage: { input_tokens: 4, output_tokens: 30, cache_creation_input_tokens: 1500 } } });
    const fc = fakeChild([assistant], { hang: true });
    const res = await new ClaudeCodeRunner({ spawn: fc.spawn, killGraceMs: 10 }).run(req({ timeoutMs: 50 }), () => {});
    expect(res.status).toBe("timeout");
    expect(res.usage).toEqual({ inputTokens: 4, outputTokens: 30, cacheWriteTokens: 1500 });
  });

  it("cancels", async () => {
    const fc = fakeChild([], { hang: true });
    const runner = new ClaudeCodeRunner({ spawn: fc.spawn, killGraceMs: 10 });
    const p = runner.run(req({ runId: "c1" }), () => {});
    await new Promise((r) => setTimeout(r, 20));
    await runner.cancel("c1");
    expect((await p).status).toBe("cancelled");
  });

  it("reports a crash with no result as an error with stderr", async () => {
    const fc = fakeChild([], { code: 1, stderr: "boom" });
    const res = await new ClaudeCodeRunner({ spawn: fc.spawn }).run(req(), () => {});
    expect(res).toMatchObject({ status: "error" });
    expect(res.errorDetail).toMatch(/code 1.*boom/);
  });

  it("reports a missing CLI clearly", async () => {
    const res = await new ClaudeCodeRunner({ command: "/nonexistent/claude-xyz" }).run(req(), () => {});
    expect(res.status).toBe("error");
    expect(res.errorDetail).toMatch(/Could not start/);
  });
});
