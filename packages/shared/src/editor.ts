/**
 * Build mode (design §5.3, M3): pure layout edits shared by the browser editor
 * and the tests. Every function takes a layout and returns a new one; nothing
 * here mutates its input, so undo is just keeping old layouts.
 *
 * Two rules from §5.1 shape this file:
 *  - Paths are drawn building to building. `connectOptions` works out which
 *    ports can join two buildings, so the user never picks ports by hand
 *    unless there is a real choice (an Inspector's review or its piece).
 *  - Only a channel may point back, and only from a Rain Gauge's retry port.
 *    `canConnect` refuses any other edge that would close a cycle, so a
 *    backwards path cannot be drawn at all, not just flagged afterwards.
 */
import { LAYOUT_SCHEMA_ID, inPorts, nodeSchema, outPorts, splitRef, type Layout, type LayoutEdge, type LayoutNode, type NodeType } from "./layout.ts";
import { ENGINE_NODE_TYPES } from "./layout.ts";

/** Tiles every farm keeps for the Farmhouse, the Notice Board and the Water Tank (§5.1). */
export const FIXED_TILES = {
  farmhouse: [1, 1] as [number, number],
  notice: [4, 1] as [number, number],
  tank: [14, 1] as [number, number],
};

export interface PaletteEntry {
  type: NodeType;
  /** The digit that picks it in Build mode (§5.3: `1`–`9`). */
  key: string;
  label: string;
  /** Plain words for work mode and first-time hints. */
  plain: string;
  /** False for buildings the engine cannot run yet (Crossroads and Market Stall arrive with M4). */
  available: boolean;
}

export const PALETTE: readonly PaletteEntry[] = [
  { type: "seed_shed", key: "1", label: "Seed Shed", plain: "job input: the task and notes from your Brain", available: true },
  { type: "plot", key: "2", label: "Plot", plain: "one farmhand does one piece of work", available: true },
  { type: "barn", key: "3", label: "Barn", plain: "merges what arrives into the deliverable", available: true },
  { type: "inspector_hut", key: "4", label: "Inspector's Hut", plain: "reviews a piece from one angle", available: true },
  { type: "rain_gauge", key: "5", label: "Rain Gauge", plain: "checks a review: pass it on or send it back", available: true },
  { type: "long_table", key: "6", label: "Long Table", plain: "every author reads the others' pieces and revises once", available: true },
  { type: "crossroads", key: "7", label: "Crossroads", plain: "routes to one of several branches (arrives in M4)", available: false },
  { type: "market_stall", key: "8", label: "Market Stall", plain: "one outbound action, always asks you first (arrives in M4)", available: false },
];

export const PORT_LABELS: Record<string, string> = {
  out: "piece",
  through: "piece, unchanged",
  pass: "pass",
  retry: "retry (channel back)",
  receipt: "receipt",
  in: "input",
  refs: "reference",
  review: "review",
};

export function portLabel(node: LayoutNode | undefined, port: string): string {
  if (node?.type === "inspector_hut" && port === "out") return "review";
  const seat = /^out_(\d+)$/.exec(port);
  if (seat) return `seat ${seat[1]}'s revision`;
  return PORT_LABELS[port] ?? port;
}

// ---- building blocks ----

const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;

export function nodeById(l: Layout, id: string): LayoutNode | undefined {
  return l.nodes.find((n) => n.id === id);
}

/** Forward in-edges into a node's `in` port (what sizes a Long Table's seats). */
export function inCount(l: Layout, id: string, port = "in"): number {
  return l.edges.filter((e) => e.kind === "path" && splitRef(e.to).node === id && splitRef(e.to).port === port).length;
}

/** Nodes reachable from `from` along forward paths, including itself. */
export function forwardReach(l: Layout, from: string): Set<string> {
  const out = new Map<string, string[]>();
  for (const e of l.edges) {
    if (e.kind !== "path") continue;
    const f = splitRef(e.from).node;
    out.set(f, [...(out.get(f) ?? []), splitRef(e.to).node]);
  }
  const seen = new Set([from]);
  const stack = [from];
  while (stack.length) {
    for (const x of out.get(stack.pop()!) ?? []) {
      if (!seen.has(x)) {
        seen.add(x);
        stack.push(x);
      }
    }
  }
  return seen;
}

/** A fresh, slug-shaped id such as `plot_2` (V11 wants `^[a-z][a-z0-9_-]{0,31}$`). */
export function nextId(l: Layout, type: NodeType): string {
  const base = type === "inspector_hut" ? "hut" : type === "rain_gauge" ? "gauge" : type === "long_table" ? "table" : type === "seed_shed" ? "seed" : type === "market_stall" ? "stall" : type;
  const taken = new Set(l.nodes.map((n) => n.id));
  if (!taken.has(base)) return base;
  for (let i = 2; ; i++) if (!taken.has(`${base}_${i}`)) return `${base}_${i}`;
}

export function isReservedTile(x: number, y: number): boolean {
  return Object.values(FIXED_TILES).some(([fx, fy]) => fx === x && fy === y);
}

export function inGrid(l: Layout, [x, y]: [number, number]): boolean {
  return Number.isInteger(x) && Number.isInteger(y) && x >= 0 && y >= 0 && x < l.grid.w && y < l.grid.h;
}

export function nodeAt(l: Layout, [x, y]: [number, number]): LayoutNode | undefined {
  return l.nodes.find((n) => n.pos[0] === x && n.pos[1] === y);
}

/** True when a building can stand on the tile: inside the grid, not a fixed building, not taken by another. */
export function tileFree(l: Layout, at: [number, number], except?: string): boolean {
  if (!inGrid(l, at) || isReservedTile(at[0], at[1])) return false;
  const there = nodeAt(l, at);
  return !there || there.id === except;
}

/** The nearest free tile to `at`, searching outwards ring by ring. */
export function freeTileNear(l: Layout, at: [number, number]): [number, number] | null {
  const [cx, cy] = [Math.min(Math.max(0, Math.round(at[0])), l.grid.w - 1), Math.min(Math.max(0, Math.round(at[1])), l.grid.h - 1)];
  for (let r = 0; r < Math.max(l.grid.w, l.grid.h); r++) {
    for (let dy = -r; dy <= r; dy++) {
      for (let dx = -r; dx <= r; dx++) {
        if (Math.max(Math.abs(dx), Math.abs(dy)) !== r) continue;
        const t: [number, number] = [cx + dx, cy + dy];
        if (tileFree(l, t)) return t;
      }
    }
  }
  return null;
}

export interface NewNodeOptions {
  /** The farmhand a new Plot or Inspector's Hut starts with. */
  agent?: string;
}

/** A new building with the defaults from §7.2, already valid on its own where it can be. */
export function makeNode(type: NodeType, id: string, pos: [number, number], o: NewNodeOptions = {}): LayoutNode {
  const config: Record<string, unknown> = {};
  if (type === "plot") Object.assign(config, { agent: o.agent ?? "pip", piece: "{{task}}" });
  if (type === "inspector_hut") Object.assign(config, { agent: o.agent ?? "juniper", angle: "clarity and accuracy", rubric: [] });
  if (type === "rain_gauge") Object.assign(config, { condition: { ">=": [{ var: "review.score" }, 4] }, max_iterations: 2, on_exhausted: "pass_with_flag" });
  if (type === "crossroads") Object.assign(config, { mode: "rule", branches: [{ port: "a", label: "A" }, { port: "b", label: "B" }], default: "a" });
  return nodeSchema.parse({ id, type, pos, config });
}

/** A new farm: just the Seed Shed, on the left of the middle row. */
export function emptyLayout(id = "my_farm", name = "My farm"): Layout {
  return {
    schema: LAYOUT_SCHEMA_ID,
    id,
    name,
    grid: { w: 16, h: 12 },
    limits: { max_runs: 12, max_buckets: 60, max_wall_minutes: 30 },
    nodes: [makeNode("seed_shed", "seed", [1, 6])],
    edges: [],
  };
}

// ---- edits ----

export function addNode(l: Layout, type: NodeType, at: [number, number], o: NewNodeOptions = {}): { layout: Layout; id: string } | null {
  const pos = tileFree(l, at) ? at : freeTileNear(l, at);
  if (!pos) return null;
  const id = nextId(l, type);
  const next = clone(l);
  next.nodes.push(makeNode(type, id, pos, o));
  return { layout: next, id };
}

/** Moves a building. Returns null when the tile is outside the grid, fixed, or taken. */
export function moveNode(l: Layout, id: string, to: [number, number]): Layout | null {
  if (!nodeById(l, id) || !tileFree(l, to, id)) return null;
  const next = clone(l);
  nodeById(next, id)!.pos = [to[0], to[1]];
  return next;
}

/** Drops edges whose ports no longer exist (a Long Table that lost a seat loses that seat's out-port). */
function pruneEdges(l: Layout): Layout {
  const byId = new Map(l.nodes.map((n) => [n.id, n]));
  l.edges = l.edges.filter((e) => {
    const f = splitRef(e.from);
    const t = splitRef(e.to);
    const fn = byId.get(f.node);
    const tn = byId.get(t.node);
    if (!fn || !tn) return false;
    if (fn.type === "long_table" && !outPorts(fn, inCount(l, fn.id)).includes(f.port)) return false;
    return true;
  });
  return l;
}

export function removeNode(l: Layout, id: string): Layout {
  const next = clone(l);
  next.nodes = next.nodes.filter((n) => n.id !== id);
  return pruneEdges(next);
}

export function removeEdge(l: Layout, index: number): Layout {
  const next = clone(l);
  next.edges.splice(index, 1);
  return pruneEdges(next);
}

/** Replaces part of a building's config. `undefined` values remove the key. */
export function updateConfig(l: Layout, id: string, patch: Record<string, unknown>): Layout {
  const next = clone(l);
  const n = nodeById(next, id);
  if (!n) return l;
  const cfg = n.config as Record<string, unknown>;
  for (const [k, v] of Object.entries(patch)) {
    if (v === undefined) delete cfg[k];
    else cfg[k] = clone(v);
  }
  return next;
}

export function setLabel(l: Layout, id: string, label: string): Layout {
  const next = clone(l);
  const n = nodeById(next, id);
  if (!n) return l;
  if (label.trim()) n.label = label.slice(0, 40);
  else delete n.label;
  return next;
}

export function setLayoutFields(l: Layout, patch: Partial<Pick<Layout, "name" | "description" | "limits">>): Layout {
  const next = clone(l);
  if (patch.name !== undefined) next.name = patch.name.slice(0, 80);
  if (patch.description !== undefined) {
    if (patch.description.trim()) next.description = patch.description.slice(0, 400);
    else delete next.description;
  }
  if (patch.limits) next.limits = { ...next.limits, ...patch.limits };
  return next;
}

// ---- connecting ----

export interface Ref {
  node: string;
  port: string;
}

export type ConnectCheck = { ok: true; kind: "path" | "channel" } | { ok: false; reason: string };

const nameOf = (n: LayoutNode) => n.label ?? n.id;
const TYPE_NAMES: Record<NodeType, string> = {
  seed_shed: "Seed Shed",
  plot: "Plot",
  barn: "Barn",
  inspector_hut: "Inspector's Hut",
  crossroads: "Crossroads",
  rain_gauge: "Rain Gauge",
  long_table: "Long Table",
  market_stall: "Market Stall",
};

/**
 * Whether an edge from `from` to `to` may be drawn, and what kind it is. The
 * kind follows from the source port: only a Rain Gauge's retry port makes a
 * channel, and everything else is a path, which must point forward.
 */
export function canConnect(l: Layout, from: Ref, to: Ref): ConnectCheck {
  const a = nodeById(l, from.node);
  const b = nodeById(l, to.node);
  if (!a || !b) return { ok: false, reason: "Both buildings must be on the farm." };
  if (a.id === b.id) return { ok: false, reason: "A building cannot feed itself." };
  if (!outPorts(a, inCount(l, a.id)).includes(from.port)) return { ok: false, reason: `${nameOf(a)} has no "${from.port}" output.` };
  const spec = inPorts(b.type).find((p) => p.name === to.port);
  if (!spec) return { ok: false, reason: b.type === "seed_shed" ? "The Seed Shed starts the farm; nothing flows into it." : `${nameOf(b)} has no "${to.port}" input.` };
  if (l.edges.some((e) => e.from === `${from.node}.${from.port}` && e.to === `${to.node}.${to.port}`)) return { ok: false, reason: "These two are already connected that way." };

  if (a.type === "rain_gauge" && from.port === "retry") {
    if ((b.type !== "plot" && b.type !== "long_table") || to.port !== "in") return { ok: false, reason: "A channel goes back to a Plot or a Long Table." };
    if (!forwardReach(l, b.id).has(a.id)) return { ok: false, reason: `A channel only goes back to a building that comes before ${nameOf(a)}. Connect the work to the gauge first.` };
    const existing = l.edges.find((e) => e.kind === "channel" && splitRef(e.from).node === a.id);
    if (existing) return { ok: false, reason: `${nameOf(a)} already sends work back to ${splitRef(existing.to).node}. Remove that channel first.` };
    return { ok: true, kind: "channel" };
  }

  if (forwardReach(l, b.id).has(a.id)) {
    return { ok: false, reason: `Paths only go forward, and ${nameOf(b)} comes before ${nameOf(a)}. To send work back, draw a channel from a Rain Gauge's retry port.` };
  }
  if (inCount(l, b.id, to.port) >= spec.max) {
    return { ok: false, reason: `${nameOf(b)}'s ${portLabel(b, to.port)} takes at most ${spec.max} ${spec.max === 1 ? "path" : "paths"}.` };
  }
  if (b.type === "long_table" && a.type !== "plot") return { ok: false, reason: "Every seat at a Long Table comes from a Plot." };
  return { ok: true, kind: "path" };
}

export interface ConnectOption {
  from: Ref;
  to: Ref;
  kind: "path" | "channel";
  /** e.g. "review → review" */
  label: string;
}

/** Order of preference when one building can feed another in more than one way. */
function rank(a: LayoutNode, b: LayoutNode, from: string, to: string): number {
  let r = 0;
  if (a.type === "inspector_hut") {
    if (b.type === "rain_gauge") r += from === "out" ? (to === "review" ? 0 : 5) : to === "in" ? 1 : 6;
    else r += from === "through" ? 0 : 2;
  }
  if (b.type === "inspector_hut") r += to === "in" ? 0 : 3;
  if (b.type === "rain_gauge" && a.type !== "inspector_hut") r += to === "in" ? 0 : 3;
  if (a.type === "rain_gauge") r += from === "retry" ? 0 : 1;
  return r;
}

/** Every way `a` can feed `b` right now, best first. Empty with a reason when there is none. */
export function connectOptions(l: Layout, a: string, b: string): { options: ConnectOption[]; reason: string | null } {
  const na = nodeById(l, a);
  const nb = nodeById(l, b);
  if (!na || !nb) return { options: [], reason: "Pick two buildings." };
  const options: ConnectOption[] = [];
  let firstReason: string | null = null;
  for (const fp of outPorts(na, Math.max(1, inCount(l, a)))) {
    for (const tp of inPorts(nb.type)) {
      const from = { node: a, port: fp };
      const to = { node: b, port: tp.name };
      const c = canConnect(l, from, to);
      if (c.ok) options.push({ from, to, kind: c.kind, label: `${portLabel(na, fp)} → ${portLabel(nb, tp.name)}` });
      else if (!firstReason && !/already connected/.test(c.reason)) firstReason = c.reason;
      else if (!firstReason) firstReason = c.reason;
    }
  }
  if (nb.type === "seed_shed") firstReason = "The Seed Shed starts the farm; nothing flows into it.";
  if (na.type === "rain_gauge" && !options.length && forwardReach(l, b).has(a)) {
    // Going back from a gauge: the channel's own reason says more than "paths only go forward".
    const back = canConnect(l, { node: a, port: "retry" }, { node: b, port: "in" });
    if (!back.ok) firstReason = back.reason;
  }
  // A Long Table's seats are numbered by its inputs; offer only the next free one.
  const filtered = options.filter((o, i, all) => {
    // An Inspector's review goes to a gauge's review port, its piece to the gauge's input; the crossed pairs make no sense.
    if (na.type === "inspector_hut" && nb.type === "rain_gauge" && (o.from.port === "out") !== (o.to.port === "review")) return false;
    if (na.type !== "long_table") return true;
    const used = new Set(l.edges.filter((e) => splitRef(e.from).node === a).map((e) => splitRef(e.from).port));
    const free = all.find((x) => !used.has(x.from.port));
    return free ? o.from.port === free.from.port : i === 0;
  });
  filtered.sort((x, y) => rank(na, nb, x.from.port, x.to.port) - rank(na, nb, y.from.port, y.to.port));
  return { options: filtered, reason: filtered.length ? null : (firstReason ?? `${TYPE_NAMES[na.type]} cannot feed ${TYPE_NAMES[nb.type]}.`) };
}

/** Draws an edge after checking it. Returns the reason instead when it may not be drawn. */
export function connect(l: Layout, from: Ref, to: Ref): { layout: Layout } | { reason: string } {
  const c = canConnect(l, from, to);
  if (!c.ok) return { reason: c.reason };
  const next = clone(l);
  const edge: LayoutEdge = { from: `${from.node}.${from.port}`, to: `${to.node}.${to.port}`, kind: c.kind };
  next.edges.push(edge);
  return { layout: next };
}

/** Edges that touch a building, with their index in `layout.edges`. */
export function edgesOf(l: Layout, id: string): { index: number; edge: LayoutEdge; dir: "in" | "out" }[] {
  const out: { index: number; edge: LayoutEdge; dir: "in" | "out" }[] = [];
  l.edges.forEach((edge, index) => {
    if (splitRef(edge.to).node === id) out.push({ index, edge, dir: "in" });
    else if (splitRef(edge.from).node === id) out.push({ index, edge, dir: "out" });
  });
  return out;
}

// ---- Tidy (§7.5 auto-layout) ----

/**
 * Longest-path wave of every node over forward paths. Works on any layout,
 * valid or not: a cycle (which the editor cannot draw, but an imported file
 * might hold) is broken where the search finds it.
 */
export function editorWaves(l: Layout): Map<string, number> {
  const ins = new Map<string, string[]>(l.nodes.map((n) => [n.id, []]));
  for (const e of l.edges) {
    if (e.kind !== "path") continue;
    const f = splitRef(e.from).node;
    const t = splitRef(e.to).node;
    if (ins.has(t) && ins.has(f)) ins.get(t)!.push(f);
  }
  const wave = new Map<string, number>();
  const visiting = new Set<string>();
  const visit = (id: string): number => {
    const known = wave.get(id);
    if (known !== undefined) return known;
    if (visiting.has(id)) return 0;
    visiting.add(id);
    const w = Math.max(-1, ...ins.get(id)!.map(visit)) + 1;
    visiting.delete(id);
    wave.set(id, w);
    return w;
  };
  for (const n of l.nodes) visit(n.id);
  return wave;
}

/**
 * Tidy: x = 1 + 3 × wave; the wave's buildings spread evenly around the middle
 * row, 2 tiles apart (§7.5). Parallel plots end up side by side, so the picture
 * matches how the farm runs. Wide or deep farms squeeze the spacing to fit.
 */
export function tidy(l: Layout): Layout {
  const next = clone(l);
  const waves = editorWaves(next);
  const maxWave = Math.max(0, ...waves.values());
  const dx = maxWave === 0 ? 3 : Math.max(1, Math.min(3, Math.floor((next.grid.w - 3) / maxWave)));
  const cols = new Map<number, LayoutNode[]>();
  for (const n of next.nodes) {
    const w = waves.get(n.id) ?? 0;
    cols.set(w, [...(cols.get(w) ?? []), n]);
  }
  const mid = Math.floor(next.grid.h / 2);
  for (const [w, list] of cols) {
    list.sort((a, b) => a.pos[1] - b.pos[1] || a.pos[0] - b.pos[0] || a.id.localeCompare(b.id));
    const gap = list.length <= 5 ? 2 : 1;
    const x = Math.min(next.grid.w - 1, 1 + dx * w);
    list.forEach((n, i) => {
      const y = Math.round(mid + gap * (i - (list.length - 1) / 2));
      n.pos = [x, Math.min(next.grid.h - 1, Math.max(2, y))];
    });
  }
  // Rare collisions (very deep or very wide farms): nudge to the nearest free tile.
  const placed: LayoutNode[] = [];
  for (const n of next.nodes) {
    const probe = { ...next, nodes: placed };
    if (!tileFree(probe, n.pos as [number, number])) n.pos = freeTileNear(probe, n.pos as [number, number]) ?? n.pos;
    placed.push(n);
  }
  return next;
}

// ---- undo / redo ----

export const HISTORY_LIMIT = 100;

export interface History {
  past: Layout[];
  present: Layout;
  future: Layout[];
}

export function historyOf(l: Layout): History {
  return { past: [], present: l, future: [] };
}

/** Records an edit. Identical layouts are not recorded, so a no-op never costs an undo step. */
export function commit(h: History, next: Layout): History {
  if (JSON.stringify(next) === JSON.stringify(h.present)) return h;
  return { past: [...h.past, h.present].slice(-HISTORY_LIMIT), present: next, future: [] };
}

export function undo(h: History): History {
  if (!h.past.length) return h;
  return { past: h.past.slice(0, -1), present: h.past[h.past.length - 1]!, future: [h.present, ...h.future].slice(0, HISTORY_LIMIT) };
}

export function redo(h: History): History {
  if (!h.future.length) return h;
  return { past: [...h.past, h.present].slice(-HISTORY_LIMIT), present: h.future[0]!, future: h.future.slice(1) };
}

// ---- starting ----

/** Building types the engine cannot run yet, as an Issue the editor can show like any other. */
export function engineIssues(l: Layout): { rule: string; level: "error"; message: string; node: string }[] {
  return l.nodes
    .filter((n) => !ENGINE_NODE_TYPES.includes(n.type))
    .map((n) => ({ rule: "M4", level: "error" as const, message: `${TYPE_NAMES[n.type]} buildings arrive in M4; this farm cannot run yet.`, node: n.id }));
}

/** A copy of a Blueprint to edit: new id and name, so the original stays as it was. */
export function duplicateLayout(l: Layout, taken: readonly string[] = []): Layout {
  const next = clone(l);
  const base = `${l.id.replace(/^bp_/, "").replace(/_copy(_\d+)?$/, "")}_copy`.slice(0, 40);
  let id = `bp_${base}`;
  for (let i = 2; taken.includes(id); i++) id = `bp_${base}_${i}`;
  next.id = id;
  next.name = `${l.name.replace(/ \(copy\)$/, "")} (copy)`;
  if (next.meta) {
    const meta = { ...next.meta };
    delete meta.author;
    meta.tags = ((meta.tags as string[] | undefined) ?? []).filter((t) => t !== "starter");
    meta.copied_from = l.id;
    next.meta = meta;
  }
  return next;
}
