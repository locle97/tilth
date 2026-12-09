/* eslint-disable prefer-const -- `[l, id] = place(...)` threads the layout through each step */
import { describe, expect, it } from "vitest";
import {
  HISTORY_LIMIT,
  MAX_CLAUSES,
  RULE_FIELDS,
  addNode,
  buildRule,
  canConnect,
  checkRule,
  commit,
  compile,
  connect,
  connectOptions,
  describeRule,
  duplicateLayout,
  editorWaves,
  emptyLayout,
  historyOf,
  isReservedTile,
  layoutHash,
  moveNode,
  parseLayout,
  parseRuleForm,
  redo,
  removeEdge,
  removeNode,
  starterBlueprint,
  tidy,
  undo,
  updateConfig,
  type Layout,
  type NodeType,
  type RuleClause,
  type RuleVarName,
} from "../src/index.ts";

function place(l: Layout, type: NodeType, at: [number, number], agent?: string): [Layout, string] {
  const r = addNode(l, type, at, agent ? { agent } : {});
  if (!r) throw new Error("no room");
  return [r.layout, r.id];
}

function link(l: Layout, a: string, b: string, pick = 0): Layout {
  const { options, reason } = connectOptions(l, a, b);
  if (!options.length) throw new Error(reason ?? "no options");
  const r = connect(l, options[pick]!.from, options[pick]!.to);
  if ("reason" in r) throw new Error(r.reason);
  return r.layout;
}

/** The first-time-user farm from the M3 acceptance criteria: two plots → Long Table → Inspector → Barn. */
export function buildAcceptanceFarm(): Layout {
  let l = emptyLayout();
  let p1, p2, table, hut, barn;
  [l, p1] = place(l, "plot", [4, 4], "pip");
  [l, p2] = place(l, "plot", [4, 8], "tansy");
  [l, table] = place(l, "long_table", [7, 6]);
  [l, hut] = place(l, "inspector_hut", [10, 6]);
  [l, barn] = place(l, "barn", [13, 6]);
  l = link(l, "seed", p1);
  l = link(l, "seed", p2);
  l = link(l, p1, table);
  l = link(l, p2, table);
  l = link(l, table, hut);
  l = link(l, hut, barn);
  return l;
}

describe("editor: placing buildings", () => {
  it("starts with only the Seed Shed and gives new buildings slug ids", () => {
    const l = emptyLayout();
    expect(l.nodes.map((n) => n.type)).toEqual(["seed_shed"]);
    const [l2, a] = place(l, "plot", [4, 4]);
    const [, b] = place(l2, "plot", [4, 6]);
    expect([a, b]).toEqual(["plot", "plot_2"]);
  });

  it("never places on a fixed building or an occupied tile", () => {
    const l = emptyLayout();
    const [l2, id] = place(l, "plot", [1, 1]); // the Farmhouse's tile
    const pos = l2.nodes.find((n) => n.id === id)!.pos;
    expect(isReservedTile(pos[0], pos[1])).toBe(false);
    const [l3, id2] = place(l2, "barn", pos as [number, number]);
    expect(l3.nodes.find((n) => n.id === id2)!.pos).not.toEqual(pos);
  });

  it("moves only to free tiles", () => {
    let l = emptyLayout();
    let p;
    [l, p] = place(l, "plot", [4, 4]);
    expect(moveNode(l, p, [1, 6])).toBeNull(); // the Seed Shed is there
    expect(moveNode(l, p, [14, 1])).toBeNull(); // the Water Tank
    expect(moveNode(l, p, [99, 1])).toBeNull();
    expect(moveNode(l, p, [6, 6])!.nodes.find((n) => n.id === p)!.pos).toEqual([6, 6]);
  });

  it("deleting a building removes its paths", () => {
    const l = buildAcceptanceFarm();
    const after = removeNode(l, "table");
    expect(after.edges.some((e) => e.from.startsWith("table.") || e.to.startsWith("table."))).toBe(false);
  });

  it("builds the acceptance farm into a layout that compiles", () => {
    const r = compile(buildAcceptanceFarm());
    expect(r.issues.filter((i) => i.level === "error")).toEqual([]);
    expect(r.plan!.waves.length).toBe(5);
  });
});

describe("editor: connecting", () => {
  it("cannot draw a backwards path, in any form", () => {
    const l = buildAcceptanceFarm();
    // barn → plot would close a cycle; so would hut → table and table → plot.
    for (const [a, ap, b, bp] of [
      ["barn", "out", "plot", "in"],
      ["hut", "through", "table", "in"],
      ["table", "out_1", "plot", "in"],
      ["hut", "out", "hut", "refs"],
    ] as const) {
      const c = canConnect(l, { node: a, port: ap }, { node: b, port: bp });
      expect(c.ok, `${a} → ${b}`).toBe(false);
    }
    expect(connectOptions(l, "barn", "plot").options).toEqual([]);
    expect(connectOptions(l, "barn", "plot").reason).toMatch(/only go forward/);
  });

  it("only a Rain Gauge's retry port makes a channel, and only back to an ancestor", () => {
    let l = buildAcceptanceFarm();
    l = removeEdge(l, l.edges.findIndex((e) => e.from === "hut.through"));
    let g;
    [l, g] = place(l, "rain_gauge", [12, 8]);
    l = link(l, "hut", g); // review → review (preferred)
    expect(l.edges.at(-1)).toMatchObject({ from: "hut.out", to: "gauge.review", kind: "path" });
    l = link(l, "hut", g); // the next option is the piece itself
    expect(l.edges.at(-1)).toMatchObject({ from: "hut.through", to: "gauge.in" });
    l = link(l, g, "barn");
    expect(l.edges.at(-1)).toMatchObject({ from: "gauge.pass", kind: "path" });
    // A channel back to a Plot before the gauge:
    const back = connectOptions(l, g, "plot");
    expect(back.options[0]).toMatchObject({ kind: "channel", from: { port: "retry" } });
    l = link(l, g, "plot");
    // A second channel from the same gauge is refused.
    expect(connectOptions(l, g, "plot_2").options).toEqual([]);
    // A channel cannot go forward to the Barn.
    expect(canConnect(l, { node: g, port: "retry" }, { node: "barn", port: "in" }).ok).toBe(false);
  });

  it("respects port limits and Long Table seats", () => {
    let l = emptyLayout();
    let hut, b1, b2;
    [l, hut] = place(l, "inspector_hut", [4, 6]);
    [l, b1] = place(l, "plot", [2, 3]);
    [l, b2] = place(l, "plot", [2, 9]);
    l = link(l, "seed", hut);
    expect(connectOptions(l, b1, hut).options.map((o) => o.to.port)).toEqual(["refs"]); // in is full
    let table;
    [l, table] = place(l, "long_table", [8, 6]);
    expect(connectOptions(l, hut, table).reason).toMatch(/Long Table comes from a Plot/);
    expect(connectOptions(l, b2, table).options.length).toBe(1);
  });

  it("the Seed Shed takes no input", () => {
    let l = emptyLayout();
    let p;
    [l, p] = place(l, "plot", [4, 6]);
    expect(connectOptions(l, p, "seed").reason).toMatch(/nothing flows into it/);
  });
});

describe("editor: undo and redo", () => {
  it(`restores the exact prior layout JSON for ${HISTORY_LIMIT} consecutive steps`, () => {
    let h = historyOf(emptyLayout());
    const snapshots: string[] = [JSON.stringify(h.present)];
    for (let i = 0; i < HISTORY_LIMIT; i++) {
      const l = h.present;
      let next: Layout;
      if (i % 3 === 0) next = addNode(l, "plot", [2 + (i % 13), 2 + (i % 9)], { agent: "pip" })!.layout;
      else if (i % 3 === 1) next = updateConfig(l, l.nodes.at(-1)!.id, { piece: `step ${i}` });
      else next = tidy(updateConfig(l, "seed", { brain_search: { query: `q${i}`, top_k: i % 9 } }));
      h = commit(h, next);
      snapshots.push(JSON.stringify(h.present));
    }
    expect(h.past.length).toBe(HISTORY_LIMIT);
    for (let i = HISTORY_LIMIT - 1; i >= 0; i--) {
      h = undo(h);
      expect(JSON.stringify(h.present)).toBe(snapshots[i]);
    }
    for (let i = 1; i <= HISTORY_LIMIT; i++) {
      h = redo(h);
      expect(JSON.stringify(h.present)).toBe(snapshots[i]);
    }
  });

  it("a no-op edit costs no undo step, and a new edit clears redo", () => {
    let h = historyOf(emptyLayout());
    h = commit(h, JSON.parse(JSON.stringify(h.present)) as Layout);
    expect(h.past.length).toBe(0);
    h = commit(h, addNode(h.present, "plot", [4, 4])!.layout);
    h = undo(h);
    expect(h.future.length).toBe(1);
    h = commit(h, addNode(h.present, "barn", [8, 4])!.layout);
    expect(h.future.length).toBe(0);
  });
});

describe("editor: Tidy", () => {
  it("puts each wave in its own column and parallel plots side by side", () => {
    const l = tidy(buildAcceptanceFarm());
    const pos = Object.fromEntries(l.nodes.map((n) => [n.id, n.pos]));
    expect(pos.seed![0]).toBe(1);
    expect(pos.plot![0]).toBe(4);
    expect(pos.plot_2![0]).toBe(4);
    expect(pos.plot![1]).not.toBe(pos.plot_2![1]);
    expect(pos.table![0]).toBe(7);
    expect(pos.barn![0]).toBe(13);
    // Tidy changes the picture, never the graph.
    expect(layoutHash(parseLayout(l).ok ? (parseLayout(l) as { layout: Layout }).layout : l)).toBe(layoutHash(buildAcceptanceFarm()));
  });

  it("keeps every starter Blueprint on the grid, on free tiles", () => {
    for (const id of ["bp_solo", "bp_split_merge", "bp_relay", "bp_maker_checkers", "bp_bake_off", "bp_huddle"]) {
      const l = tidy((parseLayout(starterBlueprint(id)) as { layout: Layout }).layout);
      const tiles = l.nodes.map((n) => n.pos.join(","));
      expect(new Set(tiles).size, id).toBe(tiles.length);
      for (const n of l.nodes) {
        expect(n.pos[0]).toBeGreaterThanOrEqual(0);
        expect(n.pos[0]).toBeLessThan(16);
        expect(isReservedTile(n.pos[0], n.pos[1])).toBe(false);
      }
    }
  });

  it("works out waves even for a layout that does not compile", () => {
    let l = emptyLayout();
    let a;
    [l, a] = place(l, "plot", [8, 8]);
    expect(editorWaves(l).get(a)).toBe(0);
  });
});

describe("editor: duplicating a starter", () => {
  it("gets a new id and name, and leaves the graph alone", () => {
    const src = (parseLayout(starterBlueprint("bp_relay")) as { layout: Layout }).layout;
    const copy = duplicateLayout(src, ["bp_relay_copy"]);
    expect(copy.id).toBe("bp_relay_copy_2");
    expect(copy.name).toBe("Pass it along (copy)");
    expect(copy.nodes).toEqual(src.nodes);
  });
});

describe("rule builder", () => {
  it("every dropdown choice builds a rule that checkRule accepts and parses back", () => {
    let n = 0;
    for (const v of Object.keys(RULE_FIELDS) as RuleVarName[]) {
      for (const op of RULE_FIELDS[v].ops) {
        for (const value of RULE_FIELDS[v].values) {
          const clause: RuleClause = { var: v, op, value };
          for (const join of ["and", "or"] as const) {
            for (let k = 1; k <= MAX_CLAUSES; k++) {
              const form = { join, clauses: Array.from({ length: k }, () => clause) };
              const rule = buildRule(form);
              expect(checkRule(rule)).toEqual([]);
              expect(parseRuleForm(rule)).toEqual(k === 1 ? { join: "and", clauses: [clause] } : form);
              n++;
            }
          }
        }
      }
    }
    expect(n).toBeGreaterThan(500);
  });

  it("pulls out-of-list choices back into the lists", () => {
    const rule = buildRule({ join: "and", clauses: [{ var: "review.verdict", op: ">=", value: 7 }] });
    expect(checkRule(rule)).toEqual([]);
    expect(parseRuleForm(rule)).not.toBeNull();
  });

  it("reads the starter gauges and describes them in words", () => {
    const mc = starterBlueprint("bp_maker_checkers") as { nodes: { id: string; config: { condition?: unknown } }[] };
    const cond = mc.nodes.find((x) => x.id === "gauge")!.config.condition;
    expect(parseRuleForm(cond)?.clauses.length).toBe(2);
    expect(describeRule(cond)).toBe("review score (lowest) is at least 4 and blocking issues (total) is 0");
    expect(parseRuleForm({ "==": [{ var: "meta.kind" }, "memo"] })).toBeNull();
    expect(describeRule({ "==": [{ var: "meta.kind" }, "memo"] })).toBe("a custom rule");
  });
});
