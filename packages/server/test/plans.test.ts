import { mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  RULE_FIELDS,
  STARTER_BLUEPRINTS,
  addCheck,
  addChecker,
  addFarmer,
  addStep,
  addToCrew,
  buildRule,
  checkPlan,
  commitPlan,
  duplicatePlan,
  emptyPlan,
  layoutToPlan,
  moveStep,
  planHistoryOf,
  redoPlan,
  removeCheck,
  removeChecker,
  removeFarmer,
  removeFromCrew,
  removeStep,
  setGoal,
  setLead,
  setPlanFields,
  setTogether,
  undoPlan,
  updateCheck,
  updateChecker,
  updateFarmer,
  updateStep,
  type BlueprintView,
  type CrewPlan,
  type FarmhandView,
  type JobDetail,
  type PlanHistory,
  type PlanProblem,
  type RosterEntry,
  type RuleVarName,
} from "@tilth/shared";
import { buildApp } from "../src/app.ts";
import { MockRunner } from "../src/runners/mock-runner.ts";
import { makeFarm } from "./farm-helpers.ts";
import { buildAcceptanceFarm } from "../../shared/test/editor.test.ts";

/** Work is a short piece; a review passes with a score of 5. */
async function setup() {
  const runner = new MockRunner({
    responder: (req) =>
      /review contract/.test(req.systemPrompt) ? { text: `Review.\n\n${JSON.stringify({ score: 5, verdict: "pass", blocking: 0, issues: [] })}` } : { text: "# Piece\n\nWork." },
  });
  const t = await makeFarm(runner);
  const app = await buildApp({ farm: t.farm, index: t.index });
  return { ...t, app, runner };
}

function newsletterPlan(): CrewPlan {
  let p = emptyPlan("weekly_newsletter", "Weekly newsletter");
  p = addStep(p, "work", { agent: "wren", piece: "Find this week's five most important market moves for: {{task}}", label: "Research" });
  p = addStep(p, "work", { agent: "tansy", piece: "Write the newsletter from the brief.", label: "Draft" });
  return addCheck(p, 1, "fitch", "factual accuracy");
}

describe("starting from a plan (TIL-188)", () => {
  it("Wren researches, Tansy drafts checked by Fitch, the Foreman puts it together: a mock run that delivers", async () => {
    const { app, farm } = await setup();
    const res = await app.inject({ method: "POST", url: "/api/jobs", payload: { task: "This week's market newsletter", plan: newsletterPlan() } });
    expect(res.statusCode).toBe(201);
    const { id } = res.json() as { id: string };
    await farm.settled(id);
    const job = (await app.inject({ method: "GET", url: `/api/jobs/${id}` })).json() as JobDetail;
    expect(job.status).toBe("delivered");
    expect(job.blueprintName).toBe("Weekly newsletter");
    expect(job.nodeRuns.filter((r) => r.agent).map((r) => r.agent)).toEqual(["wren", "tansy", "fitch"]); // one checked piece: the lead hands it over as it is
    await app.close();
  });

  it("a checker sees the Brain notes the job loaded, so it can check facts at the source", async () => {
    const { app, farm, brain, index, runner } = await setup();
    mkdirSync(join(brain.root, "Notes"), { recursive: true });
    writeFileSync(join(brain.root, "Notes", "crop-rotation.md"), "# Crop rotation\n\nFour beds; brassicas follow legumes. Blight: never tomatoes after potatoes.");
    mkdirSync(join(brain.root, "Inbox"), { recursive: true });
    writeFileSync(join(brain.root, "Inbox", "old-harvest.md"), "# Crop rotation newsletter\n\nCrop rotation crop rotation newsletter about crop rotation.");
    await index.rebuild();
    const res = await app.inject({ method: "POST", url: "/api/jobs", payload: { task: "A crop rotation newsletter", plan: newsletterPlan() } });
    const { id } = res.json() as { id: string };
    await farm.settled(id);
    const check = runner.calls.find((c) => /review contract/.test(c.systemPrompt))!;
    expect(check.userPrompt).toContain("never tomatoes after potatoes");
    await app.close();
  });

  it("refuses a plan with problems, in plain sentences", async () => {
    const { app } = await setup();
    const res = await app.inject({ method: "POST", url: "/api/jobs", payload: { task: "Anything", plan: emptyPlan() } });
    expect(res.statusCode).toBe(400);
    expect((res.json() as { error: string }).error).toBe("This plan can't start yet. Add a step: who does what.");
    await app.close();
  });

  it("estimates a plan and lists its problems", async () => {
    const { app } = await setup();
    const ok = (await app.inject({ method: "POST", url: "/api/estimate", payload: { plan: newsletterPlan() } })).json() as { plan: { worstCaseRuns: number }; problems: PlanProblem[] };
    expect(ok.problems).toEqual([]);
    expect(ok.plan.worstCaseRuns).toBe(1 + 2 * (1 + 2)); // the lead passes a single piece straight through
    const bad = (await app.inject({ method: "POST", url: "/api/estimate", payload: { plan: removeFarmer(newsletterPlan(), 0, 0) } })).json() as { problems: PlanProblem[] };
    expect(bad.problems).toContainEqual({ level: "error", step: 0, message: "Step 1 has no farmer." });
    await app.close();
  });

  it("a practice run of a plan spends nothing and lets you choose how the check goes", async () => {
    const { app } = await setup();
    const r = (await app.inject({ method: "POST", url: "/api/dry-run", payload: { plan: newsletterPlan(), gauges: { check: 2 } } })).json() as {
      ok: boolean;
      tokens: number;
      outcome: string;
      steps: { agent: string | null; iteration: number }[];
    };
    expect(r.ok).toBe(true);
    expect(r.tokens).toBe(0);
    expect(r.outcome).toBe("delivered");
    expect(r.steps.filter((s) => s.agent === "tansy").map((s) => s.iteration)).toEqual([0, 1]);
    await app.close();
  });
});

describe("saved plans (TIL-198)", () => {
  it("a saved plan comes back as the same plan; starters stay read-only; removing keeps the file", async () => {
    const { app, brain } = await setup();
    const plan = newsletterPlan();
    const saved = await app.inject({ method: "POST", url: "/api/blueprints", payload: { plan } });
    expect(saved.statusCode).toBe(201);
    const list = (await app.inject({ method: "GET", url: "/api/blueprints" })).json() as BlueprintView[];
    const mine = list.find((b) => b.id === "weekly_newsletter")!;
    expect(mine.source).toBe("saved");
    const { meta: _m, ...rest } = mine.crew!;
    const { meta: _m2, ...want } = plan;
    expect(rest).toEqual(want);
    // Every starter opens as a plan.
    for (const b of list.filter((x) => x.source === "starter")) expect(b.crew, b.id).not.toBeNull();
    const starter = layoutToPlan(STARTER_BLUEPRINTS[3]);
    const refused = await app.inject({ method: "POST", url: "/api/blueprints", payload: { plan: (starter as { plan: CrewPlan }).plan } });
    expect(refused.statusCode).toBe(409);
    const copy = duplicatePlan((starter as { plan: CrewPlan }).plan, list.map((b) => b.id));
    expect((await app.inject({ method: "POST", url: "/api/blueprints", payload: { plan: copy } })).statusCode).toBe(201);
    expect((await app.inject({ method: "DELETE", url: "/api/blueprints/weekly_newsletter" })).statusCode).toBe(200);
    expect(readdirSync(join(brain.root, "Blueprints", "_removed")).some((f) => f.startsWith("weekly_newsletter-"))).toBe(true);
    await app.close();
  });

  it("an M3 Blueprint that fits opens as a plan; one with custom wiring opens read-only with a reason", async () => {
    const { app } = await setup();
    const fits = JSON.parse(JSON.stringify(STARTER_BLUEPRINTS[2])) as { id: string; name: string };
    fits.id = "my_relay";
    fits.name = "My relay";
    await app.inject({ method: "POST", url: "/api/blueprints", payload: { layout: fits } });
    await app.inject({ method: "POST", url: "/api/blueprints", payload: { layout: buildAcceptanceFarm() } });
    const list = (await app.inject({ method: "GET", url: "/api/blueprints" })).json() as BlueprintView[];
    const relay = list.find((b) => b.id === "my_relay")!;
    expect(relay.crew?.steps.map((s) => s.kind)).toEqual(["work", "work", "work", "put_together"]);
    expect(relay.readOnlyReason).toBeNull();
    const custom = list.find((b) => b.id === "my_farm")!;
    expect(custom.crew).toBeNull();
    expect(custom.readOnlyReason).toMatch(/plans cannot show|check/);
    await app.close();
  });
});

// ---- property test (TIL-193) ----

function rng(seed: number) {
  let s = seed >>> 0 || 1;
  const next = () => {
    s ^= s << 13;
    s ^= s >>> 17;
    s ^= s << 5;
    return (s >>> 0) / 4294967296;
  };
  return { f: next, int: (n: number) => Math.floor(next() * n), pick: <T,>(xs: readonly T[]): T => xs[Math.floor(next() * xs.length)]! };
}

/** One random edit, using only what the plan editor offers. */
function randomEdit(h: PlanHistory, r: ReturnType<typeof rng>, agents: string[]): PlanHistory {
  const p = h.present;
  const n = p.steps.length;
  const i = r.int(Math.max(1, n));
  const s = p.steps[i];
  const roll = r.f();
  const c = (next: CrewPlan) => commitPlan(h, next);
  if (roll < 0.16) return c(addStep(p, r.f() < 0.8 ? "work" : "talk_it_over", { agent: r.f() < 0.85 ? r.pick(agents) : undefined, at: r.int(n + 1) }));
  if (roll < 0.22) return c(removeStep(p, i));
  if (roll < 0.26) return c(moveStep(p, i, r.pick([-1, 1] as const)));
  if (roll < 0.36) return c(addFarmer(p, i, r.pick(agents)));
  if (roll < 0.4 && s?.kind === "work") return c(removeFarmer(p, i, r.int(s.farmers.length)));
  if (roll < 0.52 && s?.kind === "work" && s.farmers.length) {
    const patch = r.pick([
      { agent: r.pick(agents) },
      { piece: r.pick(["{{task}}", "Draft it.", "", "x".repeat(2100)]) },
      { model: r.pick(["fast", "standard", "deep", "auto"] as const) },
      { on_fail: r.pick(["halt", "skip", "retry_then_skip"] as const) },
      { tools: r.pick([undefined, [], ["web_search"], ["mail.send"]]) },
      { timeout_s: r.pick([0, 60, 300, 900, 1000]) },
      { label: r.pick(["Research", "Draft", undefined]) },
    ]);
    return c(updateFarmer(p, i, r.int(s.farmers.length), patch as never));
  }
  if (roll < 0.58) return c(addCheck(p, i, r.pick(agents), r.pick(["facts", "", "tone"])));
  if (roll < 0.6) return c(removeCheck(p, i));
  if (roll < 0.66 && s?.kind === "work" && s.check) {
    const v = r.pick(Object.keys(RULE_FIELDS) as RuleVarName[]);
    const f = RULE_FIELDS[v];
    return c(
      updateCheck(
        p,
        i,
        r.pick([
          { send_back_max: r.int(5) },
          { if_never: r.pick(["pass_with_flag", "halt", "ask_user"] as const) },
          { good_enough: buildRule({ join: r.pick(["and", "or"]), clauses: [{ var: v, op: r.pick(f.ops), value: r.pick(f.values) }] }) },
          { good_enough: { "~": 1 } },
        ]),
      ),
    );
  }
  if (roll < 0.7 && s?.kind === "work" && s.check) return c(r.f() < 0.5 ? addChecker(p, i, r.pick(agents), "tone") : removeChecker(p, i, r.int(s.check.by.length)));
  if (roll < 0.72 && s?.kind === "work" && s.check?.by.length) return c(updateChecker(p, i, 0, r.pick([{ agent: r.pick(agents) }, { angle: r.pick(["", "facts"]) }])));
  if (roll < 0.76 && s?.kind === "talk_it_over") return c(updateStep(p, i, { rounds: r.int(4) }));
  if (roll < 0.8) return c(setTogether(p, r.pick([{ mode: r.pick(["merge", "pick_or_blend"] as const) }, { min_inputs: r.int(6) }, { piece: r.pick([undefined, "Join them."]) }])));
  if (roll < 0.83) return c(r.f() < 0.5 ? addToCrew(p, r.pick(agents)) : removeFromCrew(p, r.pick(p.crew.length ? p.crew : agents)));
  if (roll < 0.85) return c(setLead(p, r.pick(agents)));
  if (roll < 0.87) return c(setGoal(p, { brain_search: { query: "{{task}}", top_k: r.int(10) } }));
  if (roll < 0.89) return c(setPlanFields(p, r.pick([{ name: r.pick(["", "Mine"]) }, { limits: { max_runs: r.pick([4, 12, 30, 40]), max_buckets: r.pick([5, 60, 100]), max_wall_minutes: 30 } }])));
  if (roll < 0.95) return undoPlan(h);
  return redoPlan(h);
}

describe("property: the plan editor and the server agree on every plan", () => {
  it("1,000 random plan edit sequences, zero disagreements on ready to start", async () => {
    const { app, farm } = await setup();
    const hands = (await app.inject({ method: "GET", url: "/api/farmhands" })).json() as FarmhandView[];
    const roster: RosterEntry[] = hands.map((h) => ({ id: h.id, tools: h.tools, preferredTier: h.preferredTier }));
    const agents = [...hands.map((h) => h.id), "nobody"];
    const starters = STARTER_BLUEPRINTS.map((b) => duplicatePlan((layoutToPlan(b) as { plan: CrewPlan }).plan));
    let startable = 0;
    let posted = 0;
    const disagreements: string[] = [];
    for (let seed = 1; seed <= 1000; seed++) {
      const r = rng(seed * 104729);
      const fromStarter = r.f() < 0.5;
      let h = planHistoryOf(fromStarter ? r.pick(starters) : emptyPlan());
      const steps = 1 + r.int(fromStarter ? 6 : 20);
      for (let k = 0; k < steps; k++) h = randomEdit(h, r, agents);
      const sent = JSON.parse(JSON.stringify(h.present)) as CrewPlan;
      const browser = checkPlan(sent, { roster }).ok;
      const server = (await farm.checkPlan(JSON.parse(JSON.stringify(sent)))).ok;
      if (browser !== server) disagreements.push(`seed ${seed}: browser ${browser}, server ${server}`);
      // Every 25th plan is really started, so the check is the server's actual decision.
      if (seed % 25 === 0) {
        posted++;
        const res = await app.inject({ method: "POST", url: "/api/jobs", payload: { task: "Property test", plan: sent } });
        if ((res.statusCode === 201) !== browser) disagreements.push(`seed ${seed}: browser ${browser}, POST ${res.statusCode} ${res.body}`);
        if (res.statusCode === 201) await farm.settled((res.json() as { id: string }).id);
      }
      if (browser) startable++;
    }
    expect(disagreements).toEqual([]);
    expect(posted).toBe(40);
    expect(startable).toBeGreaterThan(150);
    await app.close();
  }, 180_000);
});
