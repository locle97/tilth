import { describe, expect, it } from "vitest";
import { compile, nodeAt, type Layout } from "@tilth/shared";
import { initialEditor, keyToCmd, reduce, type EditorState } from "../src/build/editor-state.ts";

const ctx = { agents: ["foreman", "pip", "tansy", "wren", "juniper", "fitch"] };

/** Presses keys like a person would: "2", "Enter", "ArrowRight", "Shift+ArrowUp", "Ctrl+z". */
function press(s: EditorState, ...keys: string[]): EditorState {
  for (const raw of keys) {
    const parts = raw.split("+");
    const key = parts.pop()!;
    const e = { key, shiftKey: parts.includes("Shift"), ctrlKey: parts.includes("Ctrl"), metaKey: false };
    const cmd = keyToCmd(e, s);
    if (!cmd || typeof cmd === "string") throw new Error(`"${raw}" is not a build key here`);
    s = reduce(s, cmd, ctx);
  }
  return s;
}

const right = (n: number) => Array<string>(n).fill("ArrowRight");
const down = (n: number) => Array<string>(n).fill("ArrowDown");
const up = (n: number) => Array<string>(n).fill("ArrowUp");
const left = (n: number) => Array<string>(n).fill("ArrowLeft");

describe("Build mode by keyboard alone", () => {
  it("builds two plots → Long Table → Inspector → Barn from an empty farm", () => {
    let s = initialEditor(); // cursor on the Seed Shed at (1, 6)
    expect(s.cursor).toEqual([1, 6]);
    // Place: two plots, a Long Table, an Inspector's Hut, a Barn.
    s = press(s, ...right(3), ...up(2), "2", "Enter"); // plot at (4, 4)
    s = press(s, ...down(4), "2", "Enter"); // plot_2 at (4, 8)
    s = press(s, ...right(3), ...up(2), "6", "Enter"); // table at (7, 6)
    s = press(s, ...right(3), "4", "Enter"); // hut at (10, 6)
    s = press(s, ...right(3), "3", "Enter"); // barn at (13, 6)
    // Connect: C on the source, move, Enter on the target.
    s = press(s, ...left(12), "c", ...right(3), ...up(2), "Enter"); // seed → plot
    s = press(s, ...left(3), ...down(2), "c", ...right(3), ...down(2), "Enter"); // seed → plot_2
    s = press(s, "c", ...right(3), ...up(2), "Enter"); // plot_2 → table
    s = press(s, ...left(3), ...up(2), "c", ...right(3), ...down(2), "Enter"); // plot → table
    s = press(s, "c", ...right(3), "Enter");
    expect(s.chooser?.options.map((o) => o.label)).toEqual(["seat 1's revision → input", "seat 1's revision → reference"]);
    s = press(s, "Enter"); // table → hut: Enter takes the first choice
    s = press(s, "c", ...right(3), "Enter", "Enter"); // hut → barn (the piece, unchanged)
    const l: Layout = s.history.present;
    expect(l.nodes.map((n) => n.type).sort()).toEqual(["barn", "inspector_hut", "long_table", "plot", "plot", "seed_shed"]);
    expect(compile(l).issues.filter((i) => i.level === "error")).toEqual([]);
    // New plots got different farmhands.
    const agents = l.nodes.flatMap((n) => (n.type === "plot" ? [n.config.agent] : []));
    expect(new Set(agents).size).toBe(2);
  });

  it("refuses a backwards path and says why", () => {
    let s = initialEditor();
    s = press(s, ...right(3), "2", "Enter", "ArrowLeft", "ArrowLeft", "ArrowLeft", "c", ...right(3), "Enter");
    expect(s.history.present.edges).toHaveLength(1);
    s = press(s, "c", ...left(3), "Enter"); // plot → seed
    expect(s.history.present.edges).toHaveLength(1);
    expect(s.flash?.tone).toBe("bad");
  });

  it("offers a choice when an Inspector feeds a Rain Gauge, picked with a digit", () => {
    let s = initialEditor();
    s = press(s, ...right(3), "4", "Enter", ...right(2), "5", "Enter"); // hut (4,6), gauge (6,6)
    s = press(s, ...left(2), "c", ...right(2), "Enter");
    expect(s.chooser?.options.map((o) => o.label)).toEqual(["review → review", "piece, unchanged → input"]);
    s = press(s, "2");
    expect(s.history.present.edges.at(-1)).toMatchObject({ from: "hut.through", to: "gauge.in" });
  });

  it("moves with Shift + arrows, deletes with Delete, and undoes with Ctrl+Z", () => {
    let s = initialEditor();
    s = press(s, ...right(3), "2", "Enter", "Shift+ArrowDown", "Shift+ArrowDown");
    expect(nodeAt(s.history.present, [4, 8])?.id).toBe("plot");
    expect(s.cursor).toEqual([4, 8]);
    s = press(s, "Delete");
    expect(s.history.present.nodes).toHaveLength(1);
    s = press(s, "Ctrl+z");
    expect(s.history.present.nodes).toHaveLength(2);
    s = press(s, "Ctrl+Shift+Z");
    expect(s.history.present.nodes).toHaveLength(1);
  });

  it("Escape cancels a connection; Enter on a building asks the panel for focus; V toggles plan view", () => {
    let s = initialEditor();
    s = press(s, "c");
    expect(s.connectFrom).toBe("seed");
    s = press(s, "Escape");
    expect(s.connectFrom).toBeNull();
    const before = s.focusPanel;
    s = press(s, "Enter");
    expect(s.focusPanel).toBe(before + 1);
    s = press(s, "v");
    expect(s.view).toBe("plan");
  });

  it("keys 7 and 8 explain that Crossroads and the Market Stall arrive in M4", () => {
    const s = press(initialEditor(), "7");
    expect(s.armed).toBeNull();
    expect(s.flash?.text).toMatch(/M4/);
  });
});
