import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { RunRequest } from "@tilth/shared";
import { MockRunner, type MockScript } from "../src/runners/mock-runner.ts";
import { makeFarm, until } from "./farm-helpers.ts";

const fixedNow = () => new Date(2026, 11, 9, 10, 0, 0);

async function withNote(dir: string, rel: string, text: string) {
  writeFileSync(join(dir, "Brain", rel), text);
}

describe("Solo on the wave engine (M1 behaviour kept)", () => {
  it("runs Seed Shed → Plot → Barn and files everything in the job folder", async () => {
    const runner = new MockRunner({ script: [{ text: "# Soil notes\n\nCover crops help.", usage: { inputTokens: 5, outputTokens: 300, cacheReadTokens: 20_000, cacheWriteTokens: 4_000 } }] });
    const t = await makeFarm(runner, { now: fixedNow });
    await withNote(t.dir, "soil.md", "# Soil\n\nCover crops improve tilth and soil structure.");
    await withNote(t.dir, "cats.md", "# Cats\n\nNothing about farming here.");
    await t.index.rebuild();

    const id = await t.farm.createJob("Summarise what I know about soil tilth", "pip");
    await t.farm.settled(id);
    const job = (await t.farm.job(id))!;

    expect(job.status).toBe("delivered");
    expect(job.folder).toBe("Jobs/2026-12-09-summarise-what-i-know-about-soil");
    expect(job.loadedNotes.map((n) => n.path)).toEqual(["soil.md"]);
    expect(job.deliverable?.path).toBe(`${job.folder}/barn.md`);
    expect(job.deliverable?.text).toContain("Cover crops help.");
    const files = readdirSync(join(t.brain.root, ...job.folder.split("/"))).sort();
    expect(files).toEqual(["_board.md", "barn.md", "plot.md", "seed.md"]);

    // Board lists the loaded notes and the token usage.
    const board = readFileSync(join(t.brain.root, ...job.folder.split("/"), "_board.md"), "utf8");
    expect(board).toContain("[[soil|Soil]]");
    expect(board).toContain("20,000 cache read");

    // Token usage is stored with cache tokens, and buckets count them.
    expect(job.usage).toMatchObject({ inputTokens: 5, outputTokens: 300, cacheReadTokens: 20_000, cacheWriteTokens: 4_000 });
    // (5 + 1.25·4000 + 0.1·20000 + 5·300) / 10000 at standard tier
    expect(job.usage.buckets).toBeCloseTo((5 + 5000 + 2000 + 1500) / 10_000, 6);
  });

  it("assembles the prompt from the farmhand file, farm rules, task and notes", async () => {
    const runner = new MockRunner({ script: [{ text: "# Done" }] });
    const t = await makeFarm(runner);
    await withNote(t.dir, "rotation.md", "# Crop rotation\n\nLegumes fix nitrogen.");
    await t.index.rebuild();
    const id = await t.farm.createJob("What do my notes say about crop rotation?", "wren");
    await t.farm.settled(id);
    const req = runner.calls[0]!;
    expect(req.systemPrompt).toMatch(/^You are Wren/);
    expect(req.systemPrompt).toContain("Prefer primary sources");
    expect(req.systemPrompt).toContain("ISO dates (2026-12-09). (farm-wide)");
    expect(req.userPrompt).toContain("What do my notes say about crop rotation?");
    expect(req.userPrompt).toContain("### Note: Crop rotation (rotation.md)");
    expect(req.allowedTools).toEqual(["WebSearch", "WebFetch"]);
  });

  it("refuses an unknown farmhand and an empty task", async () => {
    const t = await makeFarm(new MockRunner());
    await expect(t.farm.createJob("Hello", "nobody")).rejects.toThrow(/No farmhand/);
    await expect(t.farm.createJob("   ", "pip")).rejects.toThrow(/Type a task/);
  });

  it("Accept files the deliverable in Inbox, logs it in Daily and marks the job done", async () => {
    const t = await makeFarm(new MockRunner({ script: [{ text: "# Result\n\nBody." }] }), { now: fixedNow });
    const id = await t.farm.createJob("Write a haiku about soil", "tansy");
    await t.farm.settled(id);
    const filed = await t.farm.accept(id);
    expect(filed).toBe("Inbox/2026-12-09-write-a-haiku-about-soil.md");
    const job = (await t.farm.job(id))!;
    expect(job.status).toBe("done");
    expect(job.acceptedPath).toBe(filed);
    expect(await t.brain.read(filed)).toContain("Body.");
    expect(await t.brain.read("Daily/2026-12-09.md")).toContain("[[Inbox/2026-12-09-write-a-haiku-about-soil]]");
    // The accepted piece becomes searchable knowledge.
    expect(t.index.search("haiku soil").map((h) => h.path)).toContain(filed);
    await expect(t.farm.accept(id)).rejects.toThrow(/Only a delivered or partial job/);
  });

  it("revise: re-runs the plot with the note and the last version, and replaces the deliverable", async () => {
    const runner = new MockRunner({ script: [{ text: "# V1\n\nLong version." }, { text: "# V2\n\nShort." }] });
    const t = await makeFarm(runner);
    const id = await t.farm.createJob("Explain tilth", "tansy");
    await t.farm.settled(id);
    await t.farm.revise(id, "make it shorter");
    await t.farm.settled(id);
    const job = (await t.farm.job(id))!;
    expect(job.status).toBe("delivered");
    expect(job.deliverable?.path).toBe(`${job.folder}/barn.rev1.md`);
    expect(job.deliverable?.text).toContain("Short.");
    expect(job.revisionNotes).toEqual([expect.objectContaining({ n: 1, note: "make it shorter" })]);
    const second = runner.calls[1]!.userPrompt;
    expect(second).toContain("## Revise this (revision 1)");
    expect(second).toContain("make it shorter");
    expect(second).toContain("Long version.");
    // The first version is kept; the seed is not re-run.
    expect(await t.brain.read(`${job.folder}/barn.md`)).toContain("Long version.");
    expect(job.nodeRuns.filter((r) => r.nodeId === "seed")).toHaveLength(1);
    expect(runner.calls).toHaveLength(2);
  });

  it("retries a crashed run once, then succeeds", async () => {
    const t = await makeFarm(new MockRunner({ script: [{ status: "error", errorDetail: "exit 1", text: "" }, { text: "# OK" }] }));
    const id = await t.farm.createJob("Anything", "pip");
    await t.farm.settled(id);
    const job = (await t.farm.job(id))!;
    expect(job.status).toBe("delivered");
    expect(job.nodeRuns.filter((r) => r.nodeId === "plot").map((r) => [r.attempt, r.status])).toEqual([
      [1, "failed"],
      [2, "succeeded"],
    ]);
  });

  it("fails the job after a second failure and keeps a board", async () => {
    const t = await makeFarm(new MockRunner({ script: [{ status: "timeout", errorDetail: "Timed out", text: "" }] }));
    const id = await t.farm.createJob("Anything", "pip");
    await t.farm.settled(id);
    const job = (await t.farm.job(id))!;
    expect(job.status).toBe("failed");
    expect(job.error).toContain("Timed out");
    expect(job.nodeRuns.filter((r) => r.nodeId === "plot")).toHaveLength(2);
    expect(await t.brain.exists(`${job.folder}/_board.md`)).toBe(true);
  });

  it("pauses on a usage limit without retrying, and resumes", async () => {
    const runner = new MockRunner({ script: [{ status: "usage_limit", errorDetail: "usage limit reached", text: "" }, { text: "# Later" }] });
    const t = await makeFarm(runner);
    const id = await t.farm.createJob("Anything", "pip");
    await t.farm.settled(id);
    let job = (await t.farm.job(id))!;
    expect(job.status).toBe("paused");
    expect(job.pauseReason).toBe("usage_limit");
    expect(runner.calls).toHaveLength(1);
    await t.farm.resume(id);
    await t.farm.settled(id);
    job = (await t.farm.job(id))!;
    expect(job.status).toBe("delivered");
  });

  it("cancels a running job", async () => {
    const t = await makeFarm(new MockRunner({ script: [{ text: "# Slow", delayMs: 5000 }] }));
    const id = await t.farm.createJob("Anything", "pip");
    await until(() => t.store.nodeRuns(id).some((r) => r.nodeId === "plot" && r.status === "running"));
    await t.farm.cancel(id);
    await t.farm.settled(id);
    const job = (await t.farm.job(id))!;
    expect(job.status).toBe("cancelled");
    expect(job.deliverable).toBeNull();
  });

  it("streams live text and persists tool calls without their arguments", async () => {
    const runner = new MockRunner({ script: [{ text: "# Found it", toolCalls: [{ name: "WebSearch", input: { query: "secret query" } }] }] });
    const t = await makeFarm(runner);
    const texts: string[] = [];
    t.farm.onLive((m) => m.kind === "text" && texts.push(m.text));
    const id = await t.farm.createJob("Look something up", "wren");
    await t.farm.settled(id);
    expect(texts.join("")).toContain("# Found it");
    const calls = t.store.eventsSince(0, 1000, id).filter((e) => e.type === "tool.call");
    expect(calls).toHaveLength(1);
    expect(JSON.stringify(calls[0])).not.toContain("secret query");
  });

  it("publishes events only after they are committed, in order", async () => {
    const t = await makeFarm(new MockRunner({ script: [{ text: "# A" }] }));
    const seen: number[] = [];
    t.store.subscribe((e) => {
      // Every event a listener hears is already readable from the database.
      expect(t.store.eventsSince(e.seq - 1, 1)[0]?.seq).toBe(e.seq);
      seen.push(e.seq);
    });
    const id = await t.farm.createJob("Anything", "pip");
    await t.farm.settled(id);
    expect(seen.length).toBeGreaterThan(8);
    expect([...seen].sort((a, b) => a - b)).toEqual(seen);
    expect(t.store.eventsSince(0).map((e) => e.seq)).toEqual(seen);
  });
});

describe("restart recovery", () => {
  /** A runner whose run never settles: the "server" dies while it is in flight. */
  class HangingRunner extends MockRunner {
    override async run(req: RunRequest): Promise<never> {
      this.calls.push(req);
      return new Promise<never>(() => {});
    }
  }

  it("a run interrupted by a restart is retried as a new attempt; one deliverable", async () => {
    const first = await makeFarm(new HangingRunner());
    const id = await first.farm.createJob("Summarise my notes", "pip");
    await until(() => first.store.nodeRuns(id).some((r) => r.nodeId === "plot" && r.status === "running"));
    first.store.close(); // the process dies; nothing is cleaned up

    const second = await makeFarm(new MockRunner({ script: [{ text: "# After restart" }] }), { dir: first.dir });
    expect(second.farm.recover()).toEqual([id]);
    await second.farm.settled(id);
    const job = (await second.farm.job(id))!;
    expect(job.status).toBe("delivered");
    expect(job.nodeRuns.filter((r) => r.nodeId === "plot").map((r) => [r.attempt, r.status, r.error?.slice(0, 11) ?? null])).toEqual([
      [1, "failed", "interrupted"],
      [2, "succeeded", null],
    ]);
    // The seed finished before the crash and is not re-run.
    expect(job.nodeRuns.filter((r) => r.nodeId === "seed")).toHaveLength(1);
    const files = readdirSync(join(second.brain.root, ...job.folder.split("/"))).filter((f) => !f.startsWith("."));
    expect(files.sort()).toEqual(["_board.md", "barn.md", "plot.md", "seed.md"]);
  });

  it("a file written just before a crash (no record yet) is replaced, not duplicated", async () => {
    const first = await makeFarm(new HangingRunner());
    const id = await first.farm.createJob("Summarise my notes", "pip");
    await until(() => first.store.nodeRuns(id).some((r) => r.nodeId === "plot" && r.status === "running"));
    const folder = first.store.jobRow(id)!.folder;
    // Simulate: the run finished and plot.md hit the disk, then the process died before the DB commit.
    writeFileSync(join(first.brain.root, ...folder.split("/"), "plot.md"), "half-recorded old output");
    first.store.close();

    const second = await makeFarm(new MockRunner({ script: [{ text: "# Fresh" }] }), { dir: first.dir });
    second.farm.recover();
    await second.farm.settled(id);
    const files = readdirSync(join(second.brain.root, ...folder.split("/"))).filter((f) => !f.startsWith("."));
    expect(files.sort()).toEqual(["_board.md", "barn.md", "plot.md", "seed.md"]);
    expect(await second.brain.read(`${folder}/plot.md`)).toContain("# Fresh");
  });

  it("finished jobs are left alone on restart", async () => {
    const first = await makeFarm(new MockRunner({ script: [{ text: "# Done" } satisfies MockScript] }));
    const id = await first.farm.createJob("Anything", "pip");
    await first.farm.settled(id);
    first.store.close();
    const runner = new MockRunner();
    const second = await makeFarm(runner, { dir: first.dir });
    expect(second.farm.recover()).toEqual([]);
    expect(runner.calls).toHaveLength(0);
  });
});
