/**
 * Build mode's interaction state, as a pure reducer so the whole keyboard flow
 * can be tested without a browser (design §5.3 controls table, TIL-86).
 *
 * The model is a cursor on the grid. The building under the cursor is the
 * selected one; the side panel shows its settings. Keys and pointer actions
 * both become commands, so mouse and keyboard can never drift apart.
 */
import {
  PALETTE,
  addNode,
  commit,
  connect,
  connectOptions,
  emptyLayout,
  historyOf,
  inGrid,
  moveNode,
  nodeAt,
  nodeById,
  redo,
  removeNode,
  tidy,
  undo,
  type ConnectOption,
  type History,
  type Issue,
  type Layout,
  type NodeType,
} from "@tilth/shared";

export interface Flash {
  text: string;
  tone: "info" | "good" | "bad";
}

export interface EditorState {
  history: History;
  cursor: [number, number];
  /** A palette building waiting to be placed (keys 1–6, or a click on the palette). */
  armed: NodeType | null;
  /** Source building of a connection in progress (key C, or a drag from an out-port). */
  connectFrom: string | null;
  /** When two buildings can be joined in more than one way, the user picks (keys 1–4). */
  chooser: { from: string; to: string; options: ConnectOption[] } | null;
  flash: Flash | null;
  view: "farm" | "plan";
  /** Bumped to ask the side panel to take focus (key E). */
  focusPanel: number;
  help: boolean;
  /** The roster's farmhand ids, kept here so the reducer needs nothing from outside. */
  agents?: string[];
}

export interface EditorCtx {
  /** Farmhand ids on the roster, used for new Plots and Inspector's Huts. */
  agents: string[];
}

export type EditorCmd =
  | { kind: "cursor"; dx: number; dy: number }
  | { kind: "setCursor"; at: [number, number] }
  | { kind: "moveSelected"; dx: number; dy: number }
  | { kind: "arm"; type: NodeType | null }
  | { kind: "enter" }
  | { kind: "connect" }
  | { kind: "connectFrom"; id: string }
  | { kind: "connectTo"; id: string }
  | { kind: "choose"; index: number }
  | { kind: "place"; type: NodeType; at: [number, number] }
  | { kind: "move"; id: string; at: [number, number] }
  | { kind: "delete" }
  | { kind: "escape" }
  | { kind: "tidy" }
  | { kind: "undo" }
  | { kind: "redo" }
  | { kind: "toggleView" }
  | { kind: "configure" }
  | { kind: "help" }
  | { kind: "nextProblem"; issues: Issue[] }
  | { kind: "edit"; layout: Layout; flash?: Flash }
  | { kind: "load"; layout: Layout; flash?: Flash }
  | { kind: "agents"; agents: string[] };

const label = (l: Layout, id: string) => {
  const n = nodeById(l, id);
  return n ? (n.label ?? PALETTE.find((p) => p.type === n.type)?.label ?? id) : id;
};

export function initialEditor(layout: Layout = emptyLayout()): EditorState {
  const seed = layout.nodes.find((n) => n.type === "seed_shed");
  return {
    history: historyOf(layout),
    cursor: seed ? [seed.pos[0], seed.pos[1]] : [1, 6],
    armed: null,
    connectFrom: null,
    chooser: null,
    flash: null,
    view: "farm",
    focusPanel: 0,
    help: false,
  };
}

/** The farmhand a new building starts with: workers rotate so two Plots do not start as the same hand. */
export function defaultAgent(l: Layout, type: NodeType, agents: string[]): string | undefined {
  const workers = agents.filter((a) => a !== "foreman");
  if (!workers.length) return agents[0];
  if (type === "inspector_hut") return workers.find((a) => a === "juniper" || a === "fitch") ?? workers[0];
  const used = new Set(l.nodes.flatMap((n) => (n.type === "plot" && n.config.agent ? [n.config.agent] : [])));
  return workers.find((a) => !used.has(a) && a !== "fitch" && a !== "juniper") ?? workers.find((a) => !used.has(a)) ?? workers[0];
}

function edit(s: EditorState, next: Layout, flash: Flash | null = null): EditorState {
  return { ...s, history: commit(s.history, next), flash };
}

function link(s: EditorState, from: string, to: string): EditorState {
  const l = s.history.present;
  const { options, reason } = connectOptions(l, from, to);
  if (!options.length) return { ...s, connectFrom: null, chooser: null, flash: { text: reason ?? "These two cannot be connected.", tone: "bad" } };
  if (options.length > 1) {
    return {
      ...s,
      connectFrom: null,
      chooser: { from, to, options },
      flash: { text: `${label(l, from)} can feed ${label(l, to)} in ${options.length} ways. Press ${options.map((_, i) => i + 1).join(" or ")} to pick (Enter takes 1).`, tone: "info" },
    };
  }
  return apply(s, options[0]!);
}

function apply(s: EditorState, o: ConnectOption): EditorState {
  const l = s.history.present;
  const r = connect(l, o.from, o.to);
  if ("reason" in r) return { ...s, chooser: null, connectFrom: null, flash: { text: r.reason, tone: "bad" } };
  const what = o.kind === "channel" ? "Channel" : "Path";
  return { ...edit(s, r.layout, { text: `${what}: ${label(l, o.from.node)} (${o.label.split(" → ")[0]}) → ${label(l, o.to.node)}.`, tone: "good" }), chooser: null, connectFrom: null };
}

export function reduce(s: EditorState, cmd: EditorCmd, ctx: EditorCtx): EditorState {
  const l = s.history.present;
  const here = nodeAt(l, s.cursor);
  switch (cmd.kind) {
    case "cursor": {
      const at: [number, number] = [Math.min(l.grid.w - 1, Math.max(0, s.cursor[0] + cmd.dx)), Math.min(l.grid.h - 1, Math.max(0, s.cursor[1] + cmd.dy))];
      return { ...s, cursor: at, flash: s.connectFrom || s.chooser || s.armed ? s.flash : null };
    }
    case "setCursor":
      return inGrid(l, cmd.at) ? { ...s, cursor: cmd.at } : s;
    case "moveSelected": {
      if (!here) return { ...s, flash: { text: "Put the cursor on a building to move it (Shift + arrows).", tone: "info" } };
      const to: [number, number] = [here.pos[0] + cmd.dx, here.pos[1] + cmd.dy];
      const moved = moveNode(l, here.id, to);
      if (!moved) return { ...s, flash: { text: "That tile is taken or off the farm.", tone: "bad" } };
      return { ...edit(s, moved), cursor: to };
    }
    case "move": {
      const moved = moveNode(l, cmd.id, cmd.at);
      if (!moved) return { ...s, flash: { text: "That tile is taken or off the farm.", tone: "bad" } };
      return { ...edit(s, moved), cursor: cmd.at };
    }
    case "arm": {
      if (!cmd.type) return { ...s, armed: null };
      const p = PALETTE.find((x) => x.type === cmd.type)!;
      if (!p.available) return { ...s, armed: null, flash: { text: `The ${p.label} arrives in M4.`, tone: "bad" } };
      return { ...s, armed: cmd.type, connectFrom: null, chooser: null, flash: { text: `${p.label}: ${p.plain}. Press Enter to place it at the cursor, or click a tile.`, tone: "info" } };
    }
    case "place": {
      const r = addNode(l, cmd.type, cmd.at, { agent: defaultAgent(l, cmd.type, ctx.agents) });
      if (!r) return { ...s, flash: { text: "The farm is full.", tone: "bad" } };
      const n = nodeById(r.layout, r.id)!;
      const p = PALETTE.find((x) => x.type === cmd.type)!;
      const moved = n.pos[0] !== cmd.at[0] || n.pos[1] !== cmd.at[1];
      return {
        ...edit(s, r.layout, { text: `Placed a ${p.label}${moved ? " on the nearest free tile" : ""}. Press C to connect it, E to set it up.`, tone: "good" }),
        armed: null,
        cursor: [n.pos[0], n.pos[1]],
      };
    }
    case "enter": {
      if (s.chooser) return apply(s, s.chooser.options[0]!);
      if (s.connectFrom) {
        if (!here) return { ...s, flash: { text: "Move the cursor onto the building to connect to, then press Enter.", tone: "info" } };
        return link(s, s.connectFrom, here.id);
      }
      if (s.armed) return reduce(s, { kind: "place", type: s.armed, at: s.cursor }, ctx);
      if (here) return { ...s, focusPanel: s.focusPanel + 1 };
      return { ...s, flash: { text: "Pick a building with 1–6, then press Enter to place it here.", tone: "info" } };
    }
    case "connect": {
      if (s.connectFrom) return reduce(s, { kind: "enter" }, ctx);
      if (!here) return { ...s, flash: { text: "Put the cursor on the building the work comes from, then press C.", tone: "info" } };
      return { ...s, armed: null, chooser: null, connectFrom: here.id, flash: { text: `Connecting from ${label(l, here.id)}: move to the next building and press Enter. Esc cancels.`, tone: "info" } };
    }
    case "connectFrom":
      return { ...s, armed: null, chooser: null, connectFrom: cmd.id, flash: { text: `Connecting from ${label(l, cmd.id)}: drop on the next building.`, tone: "info" } };
    case "connectTo": {
      if (!s.connectFrom) return s;
      if (cmd.id === s.connectFrom) return { ...s, connectFrom: null, flash: null };
      const target = nodeById(l, cmd.id);
      const next = link(s, s.connectFrom, cmd.id);
      return target ? { ...next, cursor: [target.pos[0], target.pos[1]] } : next;
    }
    case "choose": {
      const o = s.chooser?.options[cmd.index];
      return o ? apply(s, o) : s;
    }
    case "delete": {
      if (!here) return { ...s, flash: { text: "Put the cursor on a building to remove it.", tone: "info" } };
      return edit(s, removeNode(l, here.id), { text: `Removed ${label(l, here.id)} and its paths. Ctrl+Z brings it back.`, tone: "info" });
    }
    case "escape":
      if (s.chooser || s.connectFrom || s.armed) return { ...s, chooser: null, connectFrom: null, armed: null, flash: null };
      return { ...s, help: false, flash: null };
    case "tidy":
      return edit(s, tidy(l), { text: "Tidied: each wave in its own column.", tone: "good" });
    case "undo":
      return s.history.past.length ? { ...s, history: undo(s.history), flash: { text: "Undone.", tone: "info" }, chooser: null, connectFrom: null } : { ...s, flash: { text: "Nothing to undo.", tone: "info" } };
    case "redo":
      return s.history.future.length ? { ...s, history: redo(s.history), flash: { text: "Redone.", tone: "info" } } : { ...s, flash: { text: "Nothing to redo.", tone: "info" } };
    case "toggleView":
      return { ...s, view: s.view === "farm" ? "plan" : "farm" };
    case "configure":
      if (!here) return { ...s, flash: { text: "Put the cursor on a building to set it up.", tone: "info" } };
      return { ...s, focusPanel: s.focusPanel + 1 };
    case "help":
      return { ...s, help: !s.help };
    case "nextProblem": {
      const spots = cmd.issues.filter((i) => i.node && nodeById(l, i.node)).map((i) => nodeById(l, i.node!)!);
      if (!spots.length) return { ...s, flash: { text: cmd.issues.length ? cmd.issues[0]!.message : "No problems.", tone: cmd.issues.length ? "bad" : "good" } };
      const idx = spots.findIndex((n) => n.id === here?.id);
      const next = spots[(idx + 1) % spots.length]!;
      const issue = cmd.issues.find((i) => i.node === next.id)!;
      return { ...s, cursor: [next.pos[0], next.pos[1]], flash: { text: issue.message, tone: issue.level === "error" ? "bad" : "info" } };
    }
    case "edit":
      return edit(s, cmd.layout, cmd.flash ?? null);
    case "load": {
      const fresh = initialEditor(cmd.layout);
      return { ...fresh, view: s.view, flash: cmd.flash ?? null, ...(s.agents ? { agents: s.agents } : {}) };
    }
    case "agents":
      return { ...s, agents: cmd.agents };
  }
}

/** What a key press means in Build mode; null when the key is not a build key. */
export function keyToCmd(e: { key: string; shiftKey: boolean; ctrlKey: boolean; metaKey: boolean; altKey?: boolean }, s: EditorState): EditorCmd | "dryRun" | "save" | "nextProblem" | null {
  const mod = e.ctrlKey || e.metaKey;
  const k = e.key;
  if (mod && (k === "z" || k === "Z")) return e.shiftKey ? { kind: "redo" } : { kind: "undo" };
  if (mod && (k === "y" || k === "Y")) return { kind: "redo" };
  if (mod && (k === "s" || k === "S")) return "save";
  if (mod || e.altKey) return null;
  const arrows: Record<string, [number, number]> = { ArrowUp: [0, -1], ArrowDown: [0, 1], ArrowLeft: [-1, 0], ArrowRight: [1, 0] };
  if (arrows[k]) {
    const [dx, dy] = arrows[k];
    return e.shiftKey ? { kind: "moveSelected", dx, dy } : { kind: "cursor", dx, dy };
  }
  if (/^[1-9]$/.test(k)) {
    const n = Number(k);
    if (s.chooser) return { kind: "choose", index: n - 1 };
    const p = PALETTE.find((x) => x.key === k);
    return p ? { kind: "arm", type: p.type } : null;
  }
  switch (k) {
    case "Enter":
      return { kind: "enter" };
    case "Escape":
      return { kind: "escape" };
    case "Delete":
    case "Backspace":
      return { kind: "delete" };
    case "c":
    case "C":
      return { kind: "connect" };
    case "e":
    case "E":
      return { kind: "configure" };
    case "t":
    case "T":
      return { kind: "tidy" };
    case "v":
    case "V":
      return { kind: "toggleView" };
    case "d":
    case "D":
      return "dryRun";
    case "n":
    case "N":
      return "nextProblem";
    case "?":
      return { kind: "help" };
    default:
      return null;
  }
}
