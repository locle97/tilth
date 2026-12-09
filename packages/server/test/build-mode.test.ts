import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  RULE_FIELDS,
  STARTER_BLUEPRINTS,
  addNode,
  buildRule,
  commit,
  compile,
  connect,
  connectOptions,
  duplicateLayout,
  emptyLayout,
  engineIssues,
  historyOf,
  layoutHash,
  moveNode,
  parseLayout,
  redo,
  removeEdge,
  removeNode,
  tidy,
  undo,
  updateConfig,
  type BlueprintView,
  type DryRunResult,
  type FarmhandView,
  type History,
  type JobDetail,
  type Layout,
  type NodeType,
  type RosterEntry,
  type RuleVarName,
} from "@tilth/shared";
import { buildApp } from "../src/app.ts";
import { MockRunner } from "../src/runners/mock-runner.ts";
import { makeFarm } from "./farm-helpers.ts";
import { buildAcceptanceFarm } from "../../shared/test/editor.test.ts";

async function setup() {
  const runner = new MockRunner({ script: [{ text: "# Piece\n\nWork." }] });
  const t = await makeFarm(runner);
  const app = await buildApp({ farm: t.farm, index: t.index });
  return { ...t, app, runner };
}

describe("Build mode: running a layout nobody designed in advance", () => {
  it("starts a job straight from an editor layout and delivers", async () => {
    const { app, farm } = await setup();
    const layout = buildAcceptanceFarm();
    const res = await app.inject({ method: "POST", url: "/api/jobs", payload: { task: "Plan the spring planting", layout } });
    expect(res.statusCode).toBe(201);
    const { id } = res.json() as { id: string };
    await farm.settled(id);
    const job = (await app.inject({ method: "GET", url: `/api/jobs/${id}` })).json() as JobDetail;
    expect(job.status).toBe("delivered");
    expect(job.blueprintId).toBe("my_farm");
    expect(job.layout?.nodes.map((n) => n.id).sort()).toEqual(["barn", "hut", "plot", "plot_2", "seed", "table"]);
    await app.close();
  });

  it("refuses a layout with errors, and one with a building that arrives in M4", async () => {
    const { app } = await setup();
    const bad = (await app.inject({ method: "POST", url: "/api/jobs", payload: { task: "x", layout: emptyLayout() } })).json() as { error: string };
    expect(bad.error).toMatch(/V02/);
    const withStall = addNode(buildAcceptanceFarm(), "market_stall", [14, 9])!.layout;
    const r = (await app.inject({ method: "POST", url: "/api/estimate", payload: { layout: withStall } })).json() as { issues: { rule: string }[] };
    expect(r.issues.some((i) => i.rule === "M4")).toBe(true);
    await app.close();
  });
});

describe("Blueprint library", () => {
  it("a saved Blueprint reloads to an identical layout hash", async () => {
    const { app, brain } = await setup();
    const layout = tidy({ ...buildAcceptanceFarm(), id: "bp_spring", name: "Spring planting", description: "Two drafts, a huddle, a check." });
    const saved = await app.inject({ method: "POST", url: "/api/blueprints", payload: { layout } });
    expect(saved.statusCode).toBe(201);
    const view = saved.json() as BlueprintView;
    expect(view.hash).toBe(layoutHash(layout));
    expect(existsSync(join(brain.root, "Blueprints", "bp_spring.json"))).toBe(true);

    const list = (await app.inject({ method: "GET", url: "/api/blueprints" })).json() as BlueprintView[];
    const back = list.find((b) => b.id === "bp_spring")!;
    expect(back.source).toBe("saved");
    expect(back.hash).toBe(layoutHash(layout));
    expect(layoutHash(back.layout)).toBe(layoutHash(layout));
    // Positions are kept too, so the farm looks the same when it comes back.
    expect(back.layout.nodes.map((n) => n.pos)).toEqual(layout.nodes.map((n) => n.pos));
    expect(list.filter((b) => b.source === "starter")).toHaveLength(6);

    // It runs by id like a starter.
    const est = (await app.inject({ method: "POST", url: "/api/estimate", payload: { blueprint: "bp_spring" } })).json() as { plan: { layoutHash: string } };
    expect(est.plan.layoutHash).toBe(layoutHash(layout));
    await app.close();
  });

  it("saving again replaces; starters stay as shipped; removing keeps the file", async () => {
    const { app, brain } = await setup();
    const relay = parseLayout(STARTER_BLUEPRINTS[2]) as { ok: true; layout: Layout };
    const refused = await app.inject({ method: "POST", url: "/api/blueprints", payload: { layout: relay.layout } });
    expect(refused.statusCode).toBe(409);
    expect((refused.json() as { error: string }).error).toMatch(/Edit makes your own copy/);

    const copy = duplicateLayout(relay.layout);
    await app.inject({ method: "POST", url: "/api/blueprints", payload: { layout: copy } });
    const edited = updateConfig(copy, "draft", { piece: "Write it short." });
    await app.inject({ method: "POST", url: "/api/blueprints", payload: { layout: edited } });
    const list = (await app.inject({ method: "GET", url: "/api/blueprints" })).json() as BlueprintView[];
    expect(list.filter((b) => b.id === copy.id)).toHaveLength(1);
    expect(list.find((b) => b.id === copy.id)!.hash).toBe(layoutHash(edited));

    expect((await app.inject({ method: "DELETE", url: `/api/blueprints/${copy.id}` })).statusCode).toBe(200);
    expect(((await app.inject({ method: "GET", url: "/api/blueprints" })).json() as BlueprintView[]).some((b) => b.id === copy.id)).toBe(false);
    const removed = readFileSync(join(brain.root, "Blueprints", "_removed", (await import("node:fs")).readdirSync(join(brain.root, "Blueprints", "_removed"))[0]!), "utf8");
    expect(JSON.parse(removed).id).toBe(copy.id);
    expect((await app.inject({ method: "DELETE", url: "/api/blueprints/bp_relay" })).statusCode).toBe(409);
    await app.close();
  });
});

/** 12 buildings: a brief, three drafts at a Long Table with a review loop, an edit pass, a side plot. */
function twelveNodeLayout(): Layout {
  let l: Layout = { ...emptyLayout("bp_twelve", "Twelve"), limits: { max_runs: 30, max_buckets: 200, max_wall_minutes: 30 } };
  const add = (type: NodeType, at: [number, number], agent?: string) => {
    const r = addNode(l, type, at, agent ? { agent } : {})!;
    l = r.layout;
    return r.id;
  };
  const join = (a: string, b: string, pick = 0) => {
    const { options, reason } = connectOptions(l, a, b);
    if (!options[pick]) throw new Error(`${a} → ${b}: ${reason}`);
    const r = connect(l, options[pick]!.from, options[pick]!.to);
    if ("reason" in r) throw new Error(r.reason);
    l = r.layout;
  };
  const brief = add("plot", [3, 6], "wren");
  const d = [add("plot", [5, 3], "pip"), add("plot", [5, 6], "tansy"), add("plot", [5, 9], "juniper")];
  const table = add("long_table", [7, 6]);
  const hut = add("inspector_hut", [9, 6], "fitch");
  const gauge = add("rain_gauge", [10, 6]);
  const edit = add("plot", [11, 6], "juniper");
  const hut2 = add("inspector_hut", [12, 6], "fitch");
  const side = add("plot", [8, 10], "wren");
  const barn = add("barn", [14, 6]);
  join("seed", brief);
  for (const x of d) join(brief, x);
  for (const x of d) join(x, table);
  join(table, hut);
  join(hut, gauge); // review
  join(hut, gauge); // piece
  join(gauge, edit); // pass
  join(gauge, table); // channel back
  join(edit, hut2);
  join(hut2, barn);
  join("seed", side);
  join(side, barn);
  return tidy(l);
}

describe("Walk the fields (dry run)", () => {
  it("runs a 12-node layout in under 3 seconds and spends zero tokens", async () => {
    const { app, runner, store } = await setup();
    const layout = twelveNodeLayout();
    expect(layout.nodes).toHaveLength(12);
    expect(compile(layout).issues.filter((i) => i.level === "error")).toEqual([]);
    const t0 = Date.now();
    const res = await app.inject({ method: "POST", url: "/api/dry-run", payload: { layout } });
    const ms = Date.now() - t0;
    const r = res.json() as DryRunResult;
    expect(r.ok).toBe(true);
    expect(ms).toBeLessThan(3000);
    expect(r.tokens).toBe(0);
    expect(runner.calls).toHaveLength(0); // the real farm's runner was never asked
    expect(store.listJobs()).toHaveLength(0); // and the real job list is untouched
    expect(r.outcome).toBe("delivered");
    // Wave order: the brief before the drafts, the drafts before the table.
    const first = (label: string) => r.steps.findIndex((s) => s.node === label || s.node.startsWith(`${label}.`));
    expect(first("plot")).toBeLessThan(first("plot_2"));
    expect(first("plot_2")).toBeLessThan(first("table"));
    expect(r.steps.filter((s) => s.node.startsWith("table.")).length).toBe(3); // one pass, three seats
    // Notes: each plot leaves one for the next farmhand downstream.
    expect(r.messages.length).toBeGreaterThan(0);
    expect(r.messages.every((m) => m.deliveredTo !== null)).toBe(true);
    await app.close();
  });

  it("follows the gauge choices: satisfied on pass 2, or never", async () => {
    const { app } = await setup();
    const mc = (parseLayout(STARTER_BLUEPRINTS[3]) as { ok: true; layout: Layout }).layout;
    const makerRuns = (r: DryRunResult) => r.steps.filter((s) => s.node === "maker" && s.status === "succeeded").length;

    const second = (await app.inject({ method: "POST", url: "/api/dry-run", payload: { layout: mc, gauges: { gauge: 2 } } })).json() as DryRunResult;
    expect(makerRuns(second)).toBe(2);
    expect(second.issues.some((i) => i.rule === "dry-run")).toBe(false);
    expect(second.outcome).toBe("delivered");
    expect(second.steps.some((s) => s.note === "sent the work back")).toBe(true);

    const never = (await app.inject({ method: "POST", url: "/api/dry-run", payload: { layout: mc, gauges: { gauge: 0 } } })).json() as DryRunResult;
    expect(makerRuns(never)).toBe(3);
    expect(never.outcome).toBe("done_partial");
    expect(never.outcomeNote).toMatch(/check was never fully happy/);

    const askLayout = updateConfig(mc, "gauge", { on_exhausted: "ask_user" });
    const ask = (await app.inject({ method: "POST", url: "/api/dry-run", payload: { layout: askLayout, gauges: { gauge: 0 } } })).json() as DryRunResult;
    expect(ask.outcomeNote).toMatch(/would stop to ask you/);

    const typo = (await app.inject({ method: "POST", url: "/api/dry-run", payload: { layout: mc, gauges: { nope: 0 } } })).json() as DryRunResult;
    expect(typo.outcome).toBe("delivered");
    expect(typo.issues.some((i) => i.rule === "dry-run" && i.level === "warning" && i.message.includes('"nope"'))).toBe(true);
    await app.close();
  });

  it("reports the problems of a layout that cannot run", async () => {
    const { app } = await setup();
    const r = (await app.inject({ method: "POST", url: "/api/dry-run", payload: { layout: emptyLayout() } })).json() as DryRunResult;
    expect(r.ok).toBe(false);
    expect(r.issues.some((i) => i.rule === "V02")).toBe(true);
  });
});

// ---- property test (TIL-79) ----

/** Small deterministic PRNG so a failure can be replayed from its seed. */
function rng(seed: number) {
  let s = seed >>> 0 || 1;
  const next = () => {
    s ^= s << 13;
    s ^= s >>> 17;
    s ^= s << 5;
    return (s >>> 0) / 4294967296;
  };
  return {
    f: next,
    int: (n: number) => Math.floor(next() * n),
    pick: <T,>(xs: readonly T[]): T => xs[Math.floor(next() * xs.length)]!,
  };
}

const BUILDABLE: NodeType[] = ["plot", "plot", "plot", "barn", "inspector_hut", "rain_gauge", "long_table", "seed_shed"];

/** One random editor action, using only what the editor itself offers (palette, connect options, panel choices). */
function randomEdit(h: History, r: ReturnType<typeof rng>, agents: string[]): History {
  const l = h.present;
  const ids = l.nodes.map((n) => n.id);
  const roll = r.f();
  if (roll < 0.22) {
    const res = addNode(l, r.pick(BUILDABLE), [r.int(16), r.int(12)], { agent: r.pick(agents) });
    return res ? commit(h, res.layout) : h;
  }
  if (roll < 0.55 && ids.length >= 2) {
    const { options } = connectOptions(l, r.pick(ids), r.pick(ids));
    if (!options.length) return h;
    const o = r.pick(options);
    const res = connect(l, o.from, o.to);
    return "layout" in res ? commit(h, res.layout) : h;
  }
  if (roll < 0.6 && ids.length) return commit(h, removeNode(l, r.pick(ids)));
  if (roll < 0.66 && l.edges.length) return commit(h, removeEdge(l, r.int(l.edges.length)));
  if (roll < 0.72 && ids.length) {
    const m = moveNode(l, r.pick(ids), [r.int(16), r.int(12)]);
    return m ? commit(h, m) : h;
  }
  if (roll < 0.88 && ids.length) {
    const n = l.nodes[r.int(l.nodes.length)]!;
    const patch: Record<string, unknown> = {};
    switch (n.type) {
      case "plot":
        Object.assign(patch, r.pick([{ agent: r.pick(agents) }, { on_fail: r.pick(["halt", "skip", "retry_then_skip"]) }, { model: r.pick(["fast", "standard", "deep"]) }, { board: r.pick(["none", "inputs", "full"]) }, { timeout_s: r.pick([60, 300, 900]) }, { piece: r.pick(["{{task}}", "Draft it.", ""]) }, { tools: r.pick([undefined, [], ["web_search"]]) }]));
        break;
      case "barn":
        Object.assign(patch, r.pick([{ mode: r.pick(["merge", "pick_or_blend"]) }, { min_inputs: 1 + r.int(6) }, { agent: r.pick(agents) }]));
        break;
      case "inspector_hut":
        Object.assign(patch, r.pick([{ agent: r.pick(agents) }, { angle: r.pick(["", "facts", "tone"]) }, { rubric: r.pick([[], ["Leads with the point"]]) }]));
        break;
      case "rain_gauge": {
        const v = r.pick(Object.keys(RULE_FIELDS) as RuleVarName[]);
        const f = RULE_FIELDS[v];
        Object.assign(patch, r.pick([{ max_iterations: 1 + r.int(3) }, { on_exhausted: r.pick(["pass_with_flag", "halt", "ask_user"]) }, { condition: buildRule({ join: r.pick(["and", "or"]), clauses: [{ var: v, op: r.pick(f.ops), value: r.pick(f.values) }] }) }]));
        break;
      }
      case "long_table":
        Object.assign(patch, { rounds: 1 + r.int(2) });
        break;
      case "seed_shed":
        Object.assign(patch, { brain_search: { query: "{{task}}", top_k: r.int(9) } });
        break;
    }
    return commit(h, updateConfig(l, n.id, patch));
  }
  if (roll < 0.92) return commit(h, tidy(l));
  if (roll < 0.97) return undo(h);
  return redo(h);
}

describe("property: the editor and the server agree on every layout", () => {
  it("1,000 random edit sequences, zero browser/server disagreements, no backwards edge ever drawn", async () => {
    const { app, farm } = await setup();
    const hands = (await app.inject({ method: "GET", url: "/api/farmhands" })).json() as FarmhandView[];
    const roster: RosterEntry[] = hands.map((h) => ({ id: h.id, tools: h.tools, preferredTier: h.preferredTier }));
    const agents = [...hands.map((h) => h.id), "nobody"]; // a farmhand who is not on the roster, as an imported file might name
    const starters = STARTER_BLUEPRINTS.map((b) => duplicateLayout((parseLayout(b) as { ok: true; layout: Layout }).layout));
    let startable = 0;
    const disagreements: string[] = [];
    for (let seed = 1; seed <= 1000; seed++) {
      const r = rng(seed * 7919);
      // Half start from a copy of a starter and change a few things; half build from an empty farm.
      const fromStarter = r.f() < 0.5;
      let h = historyOf(fromStarter ? r.pick(starters) : emptyLayout());
      const steps = 1 + r.int(fromStarter ? 6 : 25);
      for (let i = 0; i < steps; i++) h = randomEdit(h, r, agents);
      // What the browser sees: its own compile with the roster it fetched.
      const sent = JSON.parse(JSON.stringify(h.present)) as Layout;
      const c = compile(sent, { roster });
      const browserIssues = [...c.issues, ...(c.layout ? engineIssues(c.layout) : [])];
      const browserOk = c.ok && !browserIssues.some((x) => x.level === "error");
      // What the server decides when Start is pressed.
      const server = await farm.checkLayout(JSON.parse(JSON.stringify(sent)));
      if (browserOk !== server.ok) disagreements.push(`seed ${seed}: browser ${browserOk}, server ${server.ok}`);
      const rules = (xs: { rule: string; level: string }[]) => xs.filter((x) => x.level === "error").map((x) => x.rule).sort().join(",");
      if (rules(browserIssues) !== rules(server.issues)) disagreements.push(`seed ${seed}: rules ${rules(browserIssues)} vs ${rules(server.issues)}`);
      // The editor can never draw a backwards path or a channel that does not start at a gauge's retry port.
      expect(browserIssues.filter((x) => x.rule === "V03"), `seed ${seed}`).toEqual([]);
      expect(browserIssues.filter((x) => x.rule === "V04" && /must start at a Rain Gauge|can only start a channel/.test(x.message)), `seed ${seed}`).toEqual([]);
      if (browserOk) startable++;
    }
    expect(disagreements).toEqual([]);
    // The sequences reach plenty of startable farms, so the agreement means something.
    expect(startable).toBeGreaterThan(100);
    await app.close();
  }, 120_000);
});
