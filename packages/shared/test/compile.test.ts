import { describe, expect, it } from "vitest";
import {
  CACHE_READ_WEIGHT,
  CACHE_WRITE_WEIGHT,
  STARTER_BLUEPRINTS,
  compile,
  estimateRunBuckets,
  evaluateRule,
  layoutHash,
  observedKey,
  parseLayout,
  ruleHolds,
  starterBlueprint,
} from "../src/index.ts";

const byId = (id: string) => starterBlueprint(id)!;

describe("compile: the six starter Blueprints match Appendix A", () => {
  const expected: Record<string, { waves: number; runs: number }> = {
    bp_solo: { waves: 2, runs: 1 },
    bp_split_merge: { waves: 2, runs: 4 },
    bp_relay: { waves: 4, runs: 4 },
    bp_maker_checkers: { waves: 4, runs: 10 },
    bp_bake_off: { waves: 2, runs: 4 },
    bp_huddle: { waves: 3, runs: 7 },
  };
  for (const [id, e] of Object.entries(expected)) {
    it(id, () => {
      const r = compile(byId(id));
      expect(r.ok).toBe(true);
      // Waves of agent work: the Seed Shed is wave 0.
      expect(r.plan!.waves.length - 1).toBe(e.waves);
      expect(r.plan!.worstCaseRuns).toBe(e.runs);
      expect(r.plan!.estimate.low).toBeGreaterThan(0);
      expect(r.plan!.estimate.high).toBeGreaterThanOrEqual(r.plan!.estimate.low);
      expect(r.plan!.budget).toBeGreaterThanOrEqual(r.plan!.estimate.high);
    });
  }

  it("Solo's barn is a pass-through with no agent run", () => {
    const p = compile(byId("bp_solo")).plan!;
    expect(p.nodes.barn!.passThrough).toBe(true);
    expect(p.nodes.barn!.runs).toBe(0);
  });

  it("finds the Maker + Checkers loop and counts it 1 + max_iterations times", () => {
    const p = compile(byId("bp_maker_checkers")).plan!;
    expect(p.loops).toEqual([{ gauge: "gauge", target: "maker", body: ["maker", "clarity", "facts", "gauge"], maxIterations: 2 }]);
    expect(p.nodes.maker!.worstRuns).toBe(3);
    expect(p.waves).toEqual([["seed"], ["maker"], ["clarity", "facts"], ["gauge"], ["barn"]]);
  });

  it("expands the Huddle's Long Table into one step per seat, bound to that seat's farmhand", () => {
    const p = compile(byId("bp_huddle")).plan!;
    expect(p.tableSteps.map((s) => [s.round, s.index, s.from, s.agent])).toEqual([
      [1, 1, "facts", "wren"],
      [1, 2, "notes", "pip"],
      [1, 3, "options", "tansy"],
    ]);
  });

  it("all six are valid against the starter roster", () => {
    const roster = ["foreman", "wren", "tansy", "pip", "juniper", "fitch"].map((id) => ({ id, tools: [], preferredTier: "standard" as const }));
    for (const bp of STARTER_BLUEPRINTS) expect(compile(bp, { roster }).issues).toEqual([]);
  });
});

describe("layout hash", () => {
  it("ignores positions and labels but not the graph", () => {
    const a = parseLayout(byId("bp_relay"));
    const moved = byId("bp_relay") as { nodes: { pos: number[]; label?: string }[] };
    moved.nodes[1]!.pos = [9, 9];
    moved.nodes[1]!.label = "Renamed";
    const b = parseLayout(moved);
    const changed = byId("bp_relay") as { nodes: { config: { piece?: string } }[] };
    changed.nodes[1]!.config.piece = "Something else";
    const c = parseLayout(changed);
    if (!a.ok || !b.ok || !c.ok) throw new Error("parse");
    expect(layoutHash(a.layout)).toBe(layoutHash(b.layout));
    expect(layoutHash(a.layout)).not.toBe(layoutHash(c.layout));
  });
});

describe("estimate counts cache tokens", () => {
  it("prices the prompt as a cache write and each tool turn as a cache read", () => {
    const noTools = estimateRunBuckets({ inputTokens: 4_000, outputTokens: 1_000, tools: [], tier: "standard" });
    expect(noTools).toBeCloseTo((CACHE_WRITE_WEIGHT * 4_000 + 5 * 1_000) / 10_000);
    const search = estimateRunBuckets({ inputTokens: 4_000, outputTokens: 1_000, tools: ["WebSearch"], tier: "standard" });
    expect(search).toBeCloseTo((CACHE_WRITE_WEIGHT * (4_000 + 6_000) + CACHE_READ_WEIGHT * 4_000 * 2 + 5 * 1_000) / 10_000);
    expect(estimateRunBuckets({ inputTokens: 4_000, outputTokens: 1_000, tools: [], tier: "deep" })).toBeCloseTo(noTools * 5);
  });

  it("switches to the observed median and p90 after 5 runs", () => {
    const observed = { [observedKey("plot", "tansy", "standard")]: [0.2, 0.3, 0.4, 0.5, 0.6] };
    const p = compile(byId("bp_solo"), { observed }).plan!;
    expect(p.nodes.plot!.estimate.low).toBeCloseTo(0.4);
    expect(p.nodes.plot!.estimate.high).toBeCloseTo(0.56);
    const four = { [observedKey("plot", "tansy", "standard")]: [0.2, 0.3, 0.4, 0.5] };
    expect(compile(byId("bp_solo"), { observed: four }).plan!.nodes.plot!.estimate.low).not.toBeCloseTo(0.4);
  });

  it("uses the farmhand's own tools when the plot lists none", () => {
    const roster = [{ id: "tansy", tools: ["WebSearch"], preferredTier: "standard" as const }, { id: "foreman", tools: [], preferredTier: "standard" as const }];
    const withTools = compile(byId("bp_solo"), { roster }).plan!;
    const without = compile(byId("bp_solo")).plan!;
    expect(withTools.estimate.low).toBeGreaterThan(without.estimate.low);
  });
});

describe("rule expressions", () => {
  const vars = { "review.score": 4, "review.verdict": "pass", "review.blocking": 0, "input.words": 300 };
  it("evaluates comparisons and logic", () => {
    expect(ruleHolds({ ">=": [{ var: "review.score" }, 4] }, vars)).toBe(true);
    expect(ruleHolds({ and: [{ ">=": [{ var: "review.score" }, 4] }, { "==": [{ var: "review.blocking" }, 0] }] }, vars)).toBe(true);
    expect(ruleHolds({ not: { "==": [{ var: "review.verdict" }, "pass"] } }, vars)).toBe(false);
    expect(ruleHolds({ in: [{ var: "review.verdict" }, ["pass", "ok"]] }, vars)).toBe(true);
    expect(ruleHolds({ contains: ["hello world", "world"] }, vars)).toBe(true);
  });
  it("is false, never an exception, on unknown or mistyped input", () => {
    expect(ruleHolds({ ">=": [{ var: "review.score" }, 4] }, { "review.score": null })).toBe(false);
    expect(ruleHolds({ ">=": [{ var: "review.score" }, 4] }, { "review.score": "5" })).toBe(false);
    expect(ruleHolds({ eval: "1" }, vars)).toBe(false);
    expect(evaluateRule({ var: ["missing", 7] }, vars)).toBe(7);
  });
});
