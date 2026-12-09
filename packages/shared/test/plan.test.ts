import { describe, expect, it } from "vitest";
import { STARTER_BLUEPRINTS, layoutHash, layoutToPlan, parseLayout, planToLayout, type CrewPlan, type Layout } from "../src/index.ts";

const starters = STARTER_BLUEPRINTS.map((b) => (parseLayout(b) as { ok: true; layout: Layout }).layout);

describe("planToLayout / layoutToPlan (TIL-191, TIL-192)", () => {
  for (const bp of starters) {
    it(`${bp.id} reads as a plan, round-trips, and keeps the M2 layout hash`, () => {
      const r = layoutToPlan(bp);
      expect(r.ok, r.ok ? "" : r.reason).toBe(true);
      const plan = (r as { plan: CrewPlan }).plan;
      const layout = planToLayout(plan);
      expect(layoutHash(layout)).toBe(layoutHash(bp));
      const back = layoutToPlan(layout);
      expect(back.ok).toBe(true);
      expect((back as { plan: CrewPlan }).plan).toEqual(plan);
    });
  }
});

import {
  addCheck,
  addFarmer,
  addStep,
  checkPlan,
  commitPlan,
  emptyPlan,
  formatTokens,
  planHistoryOf,
  setGoal,
  undoPlan,
  updateFarmer,
  type RosterEntry,
} from "../src/index.ts";

const roster: RosterEntry[] = ["pip", "wren", "tansy", "fitch", "juniper", "foreman"].map((id) => ({ id, tools: id === "wren" ? ["WebSearch"] : [], preferredTier: "standard" as const }));

describe("checkPlan: ready to start, in plain sentences (TIL-196)", () => {
  for (const bp of starters) {
    it(`${bp.id} is ready to start`, () => {
      const plan = (layoutToPlan(bp) as { plan: CrewPlan }).plan;
      const c = checkPlan(plan, { roster });
      expect(c.problems.filter((x) => x.level === "error")).toEqual([]);
      expect(c.ok).toBe(true);
    });
  }

  it("an empty plan says what is missing, without building names", () => {
    const c = checkPlan(emptyPlan(), { roster });
    expect(c.ok).toBe(false);
    expect(c.problems.map((x) => x.message)).toContain("Add a step: who does what.");
    for (const x of c.problems) expect(x.message).not.toMatch(/Seed Shed|Plot|Barn|Inspector|Rain Gauge|Long Table|Crossroads|Market Stall|bucket/);
  });

  it("the newsletter plan built step by step: Wren researches, Tansy drafts checked by Fitch, Foreman puts it together", () => {
    let p = emptyPlan();
    p = addStep(p, "work", { agent: "wren", piece: "Research: {{task}}", label: "Research" });
    p = addStep(p, "work", { agent: "tansy", piece: "Draft it from the research.", label: "Draft" });
    p = addCheck(p, 1, "fitch", "factual accuracy");
    const c = checkPlan(p, { roster });
    expect(c.problems).toEqual([]);
    expect(c.ok).toBe(true);
    expect(c.layout!.nodes.map((n) => n.type)).toEqual(["seed_shed", "plot", "plot", "inspector_hut", "rain_gauge", "barn"]);
    expect(c.layout!.edges).toContainEqual({ from: "check.retry", to: "tansy.in", kind: "channel" });
    expect(p.crew).toEqual(["foreman", "wren", "tansy", "fitch"]);
  });

  it("a check on a step with two farmers is a sentence on that step", () => {
    let p = addStep(emptyPlan(), "work", { agent: "wren" });
    p = addFarmer(p, 0, "pip");
    p = addCheck(p, 0, "fitch");
    const c = checkPlan(p, { roster });
    expect(c.ok).toBe(false);
    expect(c.problems).toContainEqual({ level: "error", step: 0, message: "Step 1: a check goes on a step with one farmer. Put the farmer you want checked in their own step." });
  });

  it("a farmer not on the farm is named", () => {
    const p = updateFarmer(addStep(emptyPlan(), "work", { agent: "wren" }), 0, 0, { agent: "nobody" });
    const c = checkPlan(p, { roster });
    expect(c.ok).toBe(false);
    expect(c.problems.some((x) => x.step === 0 && /no farmer called "nobody"/.test(x.message))).toBe(true);
  });

  it("formats tokens", () => {
    expect(formatTokens(6.8)).toBe("68k");
    expect(formatTokens(0.25)).toBe("2.5k");
    expect(formatTokens(150)).toBe("1.5M");
  });
});

describe("undo (TIL-197)", () => {
  it("restores the exact prior plan for 100 consecutive steps", () => {
    let h = planHistoryOf(emptyPlan());
    const seen = [h.present];
    for (let i = 0; i < 100; i++) {
      h = commitPlan(h, setGoal(h.present, { brain_search: { query: "{{task}}", top_k: i % 9 } }) === h.present ? h.present : i % 2 ? addStep(h.present, "work", { agent: "wren", piece: `step ${i}` }) : setGoal(h.present, { brain_notes: [`n${i}.md`] }));
      seen.push(h.present);
    }
    expect(h.past.length).toBe(100);
    for (let i = 99; i >= 0; i--) {
      h = undoPlan(h);
      expect(h.present).toEqual(seen[i]);
    }
  });
});

import { buildAcceptanceFarm } from "./editor.test.ts";

describe("layouts that do not fit the plan shape (TIL-187)", () => {
  it("a check with no farmer of its own is refused with a reason, and still compiles", () => {
    const l = buildAcceptanceFarm(); // two plots → long table → hut → barn: the hut checks a table, not one farmer
    const r = layoutToPlan(l);
    expect(r.ok).toBe(false);
    expect((r as { reason: string }).reason).not.toMatch(/Plot|Barn|Hut|Table/);
  });

  it("custom wiring (one step's farmer feeding only part of the next step) is refused", () => {
    const relay = starters.find((b) => b.id === "bp_relay")!;
    const l = JSON.parse(JSON.stringify(relay)) as Layout;
    l.edges.push({ from: "seed.out", to: "edit.in", kind: "path" });
    expect(layoutToPlan(l).ok).toBe(false);
  });

  it("a plan made by the editor reads back", () => {
    let p = addStep(emptyPlan(), "work", { agent: "wren" });
    p = addFarmer(p, 0, "pip");
    p = addStep(p, "talk_it_over");
    p = addStep(p, "work", { agent: "juniper", label: "Edit" });
    p = addCheck(p, 2, "fitch");
    const back = layoutToPlan(planToLayout(p));
    expect(back).toEqual({ ok: true, plan: p });
  });
});
