import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { STARTER_BLUEPRINTS, type JobEvent, type RunRequest } from "@tilth/shared";
import { MockRunner, type MockScript } from "../src/runners/mock-runner.ts";
import { mockFarmResponder } from "../src/runners/mock-farm.ts";
import { makeFarm, until } from "./farm-helpers.ts";

const who = (req: RunRequest) => /You are (\w+)/.exec(req.systemPrompt)?.[1]?.toLowerCase() ?? "?";
const isReview = (req: RunRequest) => /review contract/.test(req.systemPrompt);
const review = (score: number) => ({ text: `Review.\n\n${JSON.stringify({ score, verdict: score >= 4 ? "pass" : "revise", blocking: 0, issues: score >= 4 ? [] : [{ severity: "major", where: "intro", problem: "vague", fix: "be specific" }] })}` });

/** Runs → [agent, interval] from the persisted node.status events. */
function intervals(events: JobEvent[]): Map<string, { agent: string; start: number; end: number }> {
  const out = new Map<string, { agent: string; start: number; end: number }>();
  for (const e of events) {
    if (e.type !== "node.status") continue;
    const id = String(e.data.nodeRunId);
    const cur = out.get(id) ?? { agent: String(e.data.agent ?? ""), start: 0, end: 0 };
    if (e.data.status === "running") cur.start = Date.parse(e.ts);
    if (e.data.status === "succeeded" || e.data.status === "failed") cur.end = Date.parse(e.ts);
    out.set(id, cur);
  }
  return out;
}

describe("every starter Blueprint completes on the mock runner", () => {
  for (const bp of STARTER_BLUEPRINTS) {
    const id = (bp as { id: string }).id;
    it(id, async () => {
      const runner = new MockRunner({ responder: mockFarmResponder(0) });
      const t = await makeFarm(runner);
      const job = await t.farm.createJob("Should a small farm sell at the market or online?", undefined, { blueprint: id });
      await t.farm.settled(job);
      const d = (await t.farm.job(job))!;
      expect(d.status, d.error ?? "").toBe("delivered");
      expect(d.deliverable?.text.length).toBeGreaterThan(50);
      expect(d.blueprintId).toBe(id);
      const plan = d.plan!;
      // Agent runs never exceed the compiled worst case.
      expect(runner.calls.length).toBeLessThanOrEqual(plan.worstCaseRuns);
      const board = readFileSync(join(t.brain.root, ...d.folder.split("/"), "_board.md"), "utf8");
      expect(board).toContain(`**Blueprint:** ${d.blueprintName}`);
    });
  }
});

describe("waves", () => {
  it("Split & Merge: the three plots run at the same time (asserted from event timestamps)", async () => {
    const runner = new MockRunner({ responder: (req) => ({ text: `# Part by ${who(req)}`, delayMs: who(req) === "foreman" ? 0 : 120 }) });
    const t = await makeFarm(runner);
    const id = await t.farm.createJob("Plan the spring planting", undefined, { blueprint: "bp_split_merge" });
    await t.farm.settled(id);
    expect((await t.farm.job(id))!.status).toBe("delivered");
    const runs = [...intervals(t.store.eventsSince(0, 5000, id)).values()].filter((r) => ["wren", "pip", "tansy"].includes(r.agent));
    expect(runs).toHaveLength(3);
    const latestStart = Math.max(...runs.map((r) => r.start));
    const earliestEnd = Math.min(...runs.map((r) => r.end));
    expect(latestStart).toBeLessThan(earliestEnd);
    // The Barn starts only after the wave boundary.
    const waves = t.store.eventsSince(0, 5000, id).filter((e) => e.type === "wave.started").map((e) => e.data.nodes);
    expect(waves).toEqual([["seed"], ["facts", "notes", "options"], ["barn"]]);
  });

  it("never runs more agents at once than the concurrency limit", async () => {
    let live = 0;
    let peak = 0;
    class Counting extends MockRunner {
      override async run(req: RunRequest, on: Parameters<MockRunner["run"]>[1]) {
        live++;
        peak = Math.max(peak, live);
        try {
          return await super.run(req, on);
        } finally {
          live--;
        }
      }
    }
    const t = await makeFarm(new Counting({ responder: () => ({ text: "# x", delayMs: 40 }) }), { concurrency: 2 });
    const a = await t.farm.createJob("One", undefined, { blueprint: "bp_split_merge" });
    const b = await t.farm.createJob("Two", undefined, { blueprint: "bp_bake_off" });
    await Promise.all([t.farm.settled(a), t.farm.settled(b)]);
    expect(peak).toBe(2);
  });
});

describe("messages are delivered at wave boundaries", () => {
  it("a wave-1 note reaches the addressee's wave-2 run; a note for someone with no later run reaches the Barn", async () => {
    const runner = new MockRunner({
      responder: (req) => {
        if (who(req) === "wren") return { text: "# Brief\n\nPrices rose 4%.\n\n@tansy: lead with the 4% rise, it is the news.\n@pip: you are not on this job, but thanks." };
        return { text: `# ${who(req)} piece` };
      },
    });
    const t = await makeFarm(runner);
    const id = await t.farm.createJob("Write about this week's prices", undefined, { blueprint: "bp_relay" });
    await t.farm.settled(id);
    const job = (await t.farm.job(id))!;
    expect(job.status).toBe("delivered");
    const byAgent = (a: string) => runner.calls.find((c) => who(c) === a)!.userPrompt;
    // Stripped from Wren's artifact.
    const brief = job.artifacts.find((a) => a.nodeId === "research")!;
    expect(await t.brain.read(brief.path)).not.toContain("@tansy");
    // Tansy (wave 2) gets her note; Juniper (wave 3) does not.
    expect(byAgent("tansy")).toContain("## Notes for you");
    expect(byAgent("tansy")).toContain("lead with the 4% rise");
    expect(byAgent("juniper")).not.toContain("lead with the 4% rise");
    // Pip has no run in this job, so the Barn reads it as an undelivered note.
    expect(byAgent("foreman")).toContain("undelivered note for Pip");
    expect(byAgent("foreman")).toContain("you are not on this job");
    expect(job.messages.map((m) => [m.to, m.route])).toEqual([
      ["tansy", "direct"],
      ["pip", "barn"],
    ]);
    const board = readFileSync(join(t.brain.root, ...job.folder.split("/"), "_board.md"), "utf8");
    expect(board).toContain("**wren → tansy**");
  });

  it("parallel runs never see each other's notes; at most 3 notes per run, 280 characters each", async () => {
    const runner = new MockRunner({
      responder: (req) =>
        who(req) === "wren"
          ? { text: `# Facts\n\n@pip: a\n@tansy: b\n@foreman: c\n@all: dropped\n` }
          : who(req) === "pip"
            ? { text: `# Notes\n\n@tansy: ${"x".repeat(400)}` }
            : { text: `# ${who(req)}` },
    });
    const t = await makeFarm(runner);
    const id = await t.farm.createJob("Plan", undefined, { blueprint: "bp_split_merge" });
    await t.farm.settled(id);
    const job = (await t.farm.job(id))!;
    expect(job.messages).toHaveLength(4);
    expect(job.messages.find((m) => m.from === "pip")!.body).toHaveLength(280);
    expect(t.store.eventsSince(0, 5000, id).filter((e) => e.type === "message.dropped")).toHaveLength(2);
    // Tansy ran in the same wave as Wren and Pip: no notes for her.
    expect(runner.calls.find((c) => who(c) === "tansy")!.userPrompt).not.toContain("## Notes for you");
    // All three reach the Foreman at the Barn: one direct, two undelivered (no later run).
    const barn = runner.calls.find((c) => who(c) === "foreman")!.userPrompt;
    expect(barn).toContain("undelivered note for Pip");
    expect(barn).toContain("do not tell the reader that anything is unresolved");
    expect(barn).toContain("undelivered note for Tansy");
  });
});

describe("loops (Maker + Checkers)", () => {
  function scripted(scores: number[]) {
    let round = 0;
    let seen = 0;
    return new MockRunner({
      responder: (req): MockScript => {
        if (isReview(req)) {
          const s = scores[Math.min(round, scores.length - 1)]!;
          seen++;
          if (seen % 2 === 0) round++;
          return review(s);
        }
        return { text: `# ${who(req)} v${round + 1}` };
      },
    });
  }

  it("scores 2 then 5: exactly 2 maker runs, and the second sees the reviews", async () => {
    const runner = scripted([2, 5]);
    const t = await makeFarm(runner);
    const id = await t.farm.createJob("Draft the newsletter", undefined, { blueprint: "bp_maker_checkers" });
    await t.farm.settled(id);
    const job = (await t.farm.job(id))!;
    expect(job.status).toBe("delivered");
    const makers = runner.calls.filter((c) => who(c) === "tansy");
    expect(makers).toHaveLength(2);
    expect(makers[1]!.userPrompt).toContain("## Revise this (pass 2)");
    expect(makers[1]!.userPrompt).toContain("be specific");
    expect(makers[1]!.userPrompt).toContain("# tansy v1");
    expect(job.partial).toBeNull();
    expect(t.store.eventsSince(0, 5000, id).filter((e) => e.type === "loop.retry")).toHaveLength(1);
    // Files per pass: maker.md and maker.1.md.
    expect(job.artifacts.filter((a) => a.nodeId === "maker").map((a) => a.path.split("/").pop())).toEqual(["maker.md", "maker.1.md"]);
  });

  it("scores 2, 2, 2 with max_iterations 2: exactly 3 maker runs and the quality flag", async () => {
    const runner = scripted([2, 2, 2]);
    const t = await makeFarm(runner);
    const id = await t.farm.createJob("Draft the newsletter", undefined, { blueprint: "bp_maker_checkers" });
    await t.farm.settled(id);
    const job = (await t.farm.job(id))!;
    expect(runner.calls.filter((c) => who(c) === "tansy")).toHaveLength(3);
    expect(job.status).toBe("done_partial");
    expect(job.partial?.flags).toEqual(["quality_gate_not_met"]);
    expect(t.store.eventsSince(0, 5000, id).filter((e) => e.type === "loop.exhausted")).toHaveLength(1);
    // The Barn is told about the flag.
    expect(runner.calls.find((c) => who(c) === "foreman")!.userPrompt).toContain("flagged: quality_gate_not_met");
    expect(runner.calls.length).toBe(10);
  });

  it("a review with no JSON gets one fast repair call, then counts as unknown (fails the gauge)", async () => {
    const runner = new MockRunner({
      responder: (req) => (isReview(req) ? { text: "Looks fine to me." } : req.modelTier === "fast" ? { text: "sorry, no json" } : { text: `# ${who(req)}` }),
    });
    const t = await makeFarm(runner);
    const id = await t.farm.createJob("Draft", undefined, { blueprint: "bp_maker_checkers" });
    await t.farm.settled(id);
    const job = (await t.farm.job(id))!;
    expect(job.status).toBe("done_partial");
    expect(job.nodeRuns.filter((r) => r.nodeId.endsWith(".repair")).length).toBe(6);
    expect(job.nodeRuns.find((r) => r.nodeId === "clarity")!.meta.review).toMatchObject({ verdict: "unknown" });
  });
});

describe("failures and partial results", () => {
  it("Bake-off with one failing attempt (on_fail: skip, min_inputs: 2) finishes done_partial and names it", async () => {
    const runner = new MockRunner({
      responder: (req) => (who(req) === "pip" ? { status: "error", text: "", errorDetail: "claude exited with code 1" } : { text: `# Attempt by ${who(req)}` }),
    });
    const t = await makeFarm(runner);
    const id = await t.farm.createJob("What should I charge for a dozen eggs?", undefined, { blueprint: "bp_bake_off" });
    await t.farm.settled(id);
    const job = (await t.farm.job(id))!;
    expect(job.status).toBe("done_partial");
    expect(job.partial?.missing).toEqual([expect.objectContaining({ node: "attempt_b", label: "Attempt B (Pip)" })]);
    expect(job.partial?.missing[0]!.reason).toContain("claude exited with code 1");
    // on_fail: skip means no retry.
    expect(runner.calls.filter((c) => who(c) === "pip")).toHaveLength(1);
    const barn = runner.calls.find((c) => who(c) === "foreman")!;
    expect(barn.systemPrompt).toContain("judging a bake-off");
    expect(barn.userPrompt).toContain("Attempt B (Pip)");
    const board = readFileSync(join(t.brain.root, ...job.folder.split("/"), "_board.md"), "utf8");
    expect(board).toContain("Missing: **Attempt B (Pip)**");
  });

  it("a Barn with fewer than min_inputs fails the job and keeps the pieces", async () => {
    const runner = new MockRunner({ responder: (req) => (who(req) === "foreman" ? { text: "# never" } : who(req) === "tansy" ? { text: "# ok" } : { status: "error", text: "", errorDetail: "boom" }) });
    const t = await makeFarm(runner);
    const id = await t.farm.createJob("Price eggs", undefined, { blueprint: "bp_bake_off" });
    await t.farm.settled(id);
    const job = (await t.farm.job(id))!;
    expect(job.status).toBe("failed");
    expect(job.error).toMatch(/Only 1 of 3 pieces/);
    expect(job.artifacts.some((a) => a.nodeId === "attempt_c")).toBe(true);
  });
});

describe("Long Table (Huddle)", () => {
  it("each seat's farmhand revises once with the full board, and the Barn merges the revisions", async () => {
    const runner = new MockRunner({ responder: mockFarmResponder(0) });
    const t = await makeFarm(runner);
    const id = await t.farm.createJob("Plan a farm open day", undefined, { blueprint: "bp_huddle" });
    await t.farm.settled(id);
    const job = (await t.farm.job(id))!;
    expect(job.status).toBe("delivered");
    const table = runner.calls.filter((c) => /Long Table/.test(c.systemPrompt));
    expect(table.map(who).sort()).toEqual(["pip", "tansy", "wren"]);
    // The board digest shows every teammate's piece.
    for (const c of table) for (const n of ["facts", "notes", "options"]) expect(c.userPrompt).toContain(`### ${n}, by`);
    expect(job.artifacts.filter((a) => a.nodeId.startsWith("table.r1.")).map((a) => a.port).sort()).toEqual(["out_1", "out_2", "out_3"]);
    expect(runner.calls).toHaveLength(7);
  });
});

describe("budget cap", () => {
  it("a job with a budget below its estimate pauses with budget_cap and spends no more than the cap plus one node", async () => {
    const runner = new MockRunner({ responder: (req) => ({ text: `# ${who(req)}`, usage: { inputTokens: 5, outputTokens: 400, cacheWriteTokens: 4_000 } }) });
    const t = await makeFarm(runner);
    const est = (await t.farm.estimate("bp_split_merge")).plan!;
    // Enough for the first plot's high estimate, not for all three.
    const cap = est.nodes.facts!.estimate.high * 1.5;
    const id = await t.farm.createJob("Plan", undefined, { blueprint: "bp_split_merge", budget: cap });
    await t.farm.settled(id);
    let job = (await t.farm.job(id))!;
    expect(job.status).toBe("paused");
    expect(job.pauseReason).toBe("budget_cap");
    expect(job.usage.buckets).toBeLessThanOrEqual(cap + est.nodes.facts!.estimate.high);
    expect(t.store.eventsSince(0, 5000, id).some((e) => e.type === "budget.cap_reached")).toBe(true);
    const ran = runner.calls.length;
    expect(ran).toBeGreaterThan(0);
    expect(ran).toBeLessThan(3);

    // Raising the cap carries on by itself: the rest runs; finished plots are not re-run.
    await t.farm.setBudget(id, 50);
    await t.farm.settled(id);
    job = (await t.farm.job(id))!;
    expect(job.status).toBe("delivered");
    expect(runner.calls).toHaveLength(4);
  });

  it("a budget too small for anything pauses before the first run", async () => {
    const runner = new MockRunner({ responder: () => ({ text: "# x" }) });
    const t = await makeFarm(runner);
    const id = await t.farm.createJob("Plan", undefined, { blueprint: "bp_huddle", budget: 0.01 });
    await t.farm.settled(id);
    expect((await t.farm.job(id))!.pauseReason).toBe("budget_cap");
    expect(runner.calls).toHaveLength(0);
  });

  it("finish with what exists: skips what has not run and goes to the Barn with partial inputs", async () => {
    // Each attempt really costs 2.0 buckets.
    const runner = new MockRunner({ responder: (req) => ({ text: `# ${who(req)}`, usage: { inputTokens: 0, outputTokens: 3_000, cacheWriteTokens: 4_000 } }) });
    const t = await makeFarm(runner, { concurrency: 1 });
    const est = (await t.farm.estimate("bp_bake_off")).plan!;
    // Room for attempts A and B; C would cross the cap.
    const cap = Math.max(est.nodes.attempt_a!.estimate.high, 2 + est.nodes.attempt_b!.estimate.high) + 0.01;
    expect(4 + est.nodes.attempt_c!.estimate.high).toBeGreaterThan(cap);
    const id = await t.farm.createJob("Price eggs", undefined, { blueprint: "bp_bake_off", budget: cap });
    await t.farm.settled(id);
    expect((await t.farm.job(id))!.pauseReason).toBe("budget_cap");
    await t.farm.finishEarly(id);
    await t.farm.settled(id);
    const job = (await t.farm.job(id))!;
    expect(job.status).toBe("done_partial");
    expect(job.partial!.missing.map((m) => m.node)).toEqual(["attempt_c"]);
    expect(job.partial!.missing[0]!.reason).toMatch(/finished early/);
  });
  it("finish with what exists on a Relay hands the last finished step's piece to the Barn", async () => {
    const runner = new MockRunner({ responder: (req) => ({ text: `# Work by ${who(req)}`, usage: { inputTokens: 0, outputTokens: 20_000 } }) });
    const t = await makeFarm(runner, { concurrency: 1 });
    const est = (await t.farm.estimate("bp_relay")).plan!;
    // Room for Research only (each run really costs 10 buckets).
    const cap = est.nodes.research!.estimate.high + 0.01;
    expect(10 + est.nodes.draft!.estimate.high).toBeGreaterThan(cap);
    const id = await t.farm.createJob("Cover crops", undefined, { blueprint: "bp_relay", budget: cap });
    await t.farm.settled(id);
    expect((await t.farm.job(id))!.pauseReason).toBe("budget_cap");
    await t.farm.finishEarly(id);
    await t.farm.settled(id);
    const job = (await t.farm.job(id))!;
    expect(job.status).toBe("done_partial");
    expect(job.partial!.missing.map((m) => m.node)).toEqual(["draft", "edit"]);
    const barnPrompt = runner.calls[runner.calls.length - 1]!.userPrompt;
    expect(barnPrompt).toContain("# Work by");
    expect(job.deliverable).not.toBeNull();
  });
});

describe("token accounting for killed runs", () => {
  it("keeps the tokens an interrupted run reported before the server stopped", async () => {
    class Hanging extends MockRunner {
      override async run(req: RunRequest, onEvent: Parameters<MockRunner["run"]>[1]): Promise<never> {
        this.calls.push(req);
        onEvent({ type: "run.usage", runId: req.runId, usage: { inputTokens: 3, outputTokens: 50, cacheWriteTokens: 2_000 } });
        return new Promise<never>(() => {});
      }
    }
    const first = await makeFarm(new Hanging());
    const id = await first.farm.createJob("Summarise my notes", "pip");
    await until(() => first.store.nodeRuns(id).some((r) => r.nodeId === "plot" && r.status === "running" && r.usage.cacheWriteTokens > 0));
    first.store.close();

    const second = await makeFarm(new MockRunner({ script: [{ text: "# After", usage: { inputTokens: 2, outputTokens: 10 } }] }), { dir: first.dir });
    second.farm.recover();
    await second.farm.settled(id);
    const job = (await second.farm.job(id))!;
    const interrupted = job.nodeRuns.find((r) => r.nodeId === "plot" && r.attempt === 1)!;
    expect(interrupted.status).toBe("failed");
    expect(interrupted.usage).toMatchObject({ inputTokens: 3, outputTokens: 50, cacheWriteTokens: 2_000 });
    expect(job.usage.cacheWriteTokens).toBe(2_000);
    expect(job.usage.buckets).toBeGreaterThan(0.25);
  });
});
