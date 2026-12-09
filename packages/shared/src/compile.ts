/**
 * Validator (design §7.4, rules V01–V18) and compiler (§7.5).
 *
 * `compile(raw, ctx)` is pure and runs in the browser for live feedback and on
 * the server as the authority. It never throws on bad input: every problem is
 * an Issue with a rule ID, and a plan is returned only when there are no errors.
 */
import {
  AGENT_NODE_TYPES,
  inPorts,
  layoutHash,
  outPorts,
  parseLayout,
  splitRef,
  canonicalJson,
  nodeAgent,
  type Issue,
  type Layout,
  type LayoutNode,
  type NodeType,
} from "./layout.ts";
import { checkRule } from "./rules.ts";
import {
  BOARD_DIGEST_TOKENS,
  DIALOG_THRESHOLD,
  OUTPUT_EST,
  SYSTEM_PROMPT_TOKENS,
  defaultBudget,
  defaultRange,
  estimateRunBuckets,
  observedKey,
  observedRange,
  tokensOf,
  type ObservedCosts,
  type Range,
} from "./estimate.ts";
import { FORBIDDEN_TOOLS } from "./tool-policy.ts";
import type { ModelTier } from "./runner.ts";
import type { PlanSummary } from "./jobs.ts";

export interface RosterEntry {
  id: string;
  tools: string[];
  preferredTier: ModelTier;
}

export type ToolClass = "read" | "write" | "unknown";

export interface CompileContext {
  /** Farmhands that exist. When given, V11 checks every agent is on it. */
  roster?: RosterEntry[];
  /** Tool registry lookup (M4). `null` means the tool is not in the registry at all. */
  toolClass?: (tool: string) => ToolClass | null;
  observed?: ObservedCosts;
}

/** Farm tool names (as written in layouts) → backend names. */
export const TOOL_ALIASES: Record<string, string> = {
  web_search: "WebSearch",
  web_fetch: "WebFetch",
  websearch: "WebSearch",
  webfetch: "WebFetch",
};
export const normaliseTool = (t: string) => TOOL_ALIASES[t.toLowerCase()] ?? t;

/**
 * Built-in registry until the connector registry arrives (M4): web search and
 * fetch are read-only; shell and file tools count as write; `connector:read`
 * and `connector:write` are the coarse classes the design's examples use;
 * anything else is unknown.
 */
export function defaultToolClass(tool: string): ToolClass | null {
  const t = normaliseTool(tool);
  if (t === "WebSearch" || t === "WebFetch" || tool === "connector:read") return "read";
  if ((FORBIDDEN_TOOLS as readonly string[]).includes(t.replace(/\(.*$/, "")) || tool === "connector:write") return "write";
  return null;
}

export interface PlanLoop {
  gauge: string;
  target: string;
  body: string[];
  maxIterations: number;
}

export interface PlanBranchGroup {
  crossroads: string;
  branches: { port: string; nodes: string[] }[];
}

export interface PlanInput {
  port: string;
  from: string;
  fromPort: string;
}

export interface PlanNode {
  id: string;
  type: NodeType;
  agent: string | null;
  wave: number;
  /** Agent runs in one pass (Long Table: rounds × inputs; pass-through Barn: 0). */
  runs: number;
  /** Runs counted in the worst case (loop bodies × (1 + max_iterations)). */
  worstRuns: number;
  passThrough: boolean;
  estimate: Range;
}

export interface PlanTableStep {
  table: string;
  round: number;
  /** 1-based input index, matching `out_<index>`. */
  index: number;
  /** The Plot feeding this input; its farmhand runs the step. */
  from: string;
  agent: string | null;
}

export interface ExecutionPlan {
  layoutHash: string;
  waves: string[][];
  loops: PlanLoop[];
  branchGroups: PlanBranchGroup[];
  /** Long Table macro expansion (§7.5 step 3). */
  tableSteps: PlanTableStep[];
  worstCaseRuns: number;
  estimate: Range;
  /** The same task as a Solo job, for the "Solo would cost about N" line (§5.8). */
  solo: Range;
  /** Default budget cap: 1.5 × high, at most 100 (§8.7). */
  budget: number;
  /** True when the full estimate dialog should appear before Start. */
  needsDialog: boolean;
  nodes: Record<string, PlanNode>;
  /** Forward inputs of each node, in edge order. */
  inputs: Record<string, PlanInput[]>;
  /** Forward successors of each node. */
  successors: Record<string, string[]>;
  /** The node whose output is the deliverable. */
  terminals: string[];
}

export interface CompileResult {
  ok: boolean;
  layout: Layout | null;
  plan: ExecutionPlan | null;
  issues: Issue[];
}

const ID = /^[a-z][a-z0-9_-]{0,31}$/;
export const MAX_NODES = 24;
export const MAX_STALLS = 4;
export const MAX_LOOPS = 3;
export const RUN_CEILING = 30;
export const MAX_WAVE_WIDTH = 4;

export function compile(raw: unknown, ctx: CompileContext = {}): CompileResult {
  const parsed = parseLayout(raw);
  if (!parsed.ok) return { ok: false, layout: null, plan: null, issues: parsed.issues };
  const layout = parsed.layout;
  const issues: Issue[] = [];
  const err = (rule: string, message: string, node?: string, edge?: number) => issues.push({ rule, level: "error", message, ...(node ? { node } : {}), ...(edge !== undefined ? { edge } : {}) });
  const warn = (rule: string, message: string, node?: string) => issues.push({ rule, level: "warning", message, ...(node ? { node } : {}) });
  const toolClass = ctx.toolClass ?? defaultToolClass;

  // ---- nodes ----
  const nodes = new Map<string, LayoutNode>();
  for (const n of layout.nodes) {
    if (!ID.test(n.id)) err("V11", `Building id "${n.id}" must be a short lower-case slug.`, n.id);
    if (nodes.has(n.id)) err("V11", `Two buildings share the id "${n.id}".`, n.id);
    else nodes.set(n.id, n);
  }

  // ---- edges ----
  const fwdIn = new Map<string, PlanInput[]>();
  const fwdOut = new Map<string, { to: string; toPort: string; fromPort: string }[]>();
  const channels: { gauge: string; fromPort: string; target: string; toPort: string; index: number }[] = [];
  for (const id of nodes.keys()) {
    fwdIn.set(id, []);
    fwdOut.set(id, []);
  }
  const inCount = (id: string) => fwdIn.get(id)?.filter((i) => i.port === "in").length ?? 0;
  // First pass: forward in-counts, so Long Table out ports can be checked.
  layout.edges.forEach((e, i) => {
    const f = splitRef(e.from);
    const t = splitRef(e.to);
    const fn = nodes.get(f.node);
    const tn = nodes.get(t.node);
    if (!fn || !tn) {
      err("V11", `A ${e.kind} joins "${e.from}" to "${e.to}", but ${!fn ? f.node : t.node} is not on the farm.`, undefined, i);
      return;
    }
    if (e.kind === "channel") {
      channels.push({ gauge: f.node, fromPort: f.port, target: t.node, toPort: t.port, index: i });
      return;
    }
    if (f.port === "retry" && fn.type === "rain_gauge") {
      err("V04", `The retry port of "${f.node}" can only start a channel, not a path.`, f.node, i);
      return;
    }
    if (!inPorts(tn.type).some((p) => p.name === t.port)) {
      err("V11", `"${t.node}" (${tn.type}) has no in-port "${t.port}".`, t.node, i);
      return;
    }
    fwdIn.get(t.node)!.push({ port: t.port, from: f.node, fromPort: f.port });
    fwdOut.get(f.node)!.push({ to: t.node, toPort: t.port, fromPort: f.port });
  });
  for (const [id, outs] of fwdOut) {
    const n = nodes.get(id)!;
    const ports = outPorts(n, inCount(id));
    for (const o of outs) {
      if (!ports.includes(o.fromPort)) err("V11", `"${id}" (${n.type}) has no out-port "${o.fromPort}".`, id);
    }
  }

  // ---- V01 ----
  const seeds = layout.nodes.filter((n) => n.type === "seed_shed");
  if (seeds.length !== 1) err("V01", seeds.length ? `There are ${seeds.length} Seed Sheds; a farm needs exactly one.` : "Every farm needs a Seed Shed.");
  const seed = seeds[0]?.id;

  // ---- V11: ports and config ----
  for (const n of nodes.values()) {
    for (const p of inPorts(n.type)) {
      const c = fwdIn.get(n.id)!.filter((i) => i.port === p.name).length;
      if (c < p.min || c > p.max) err("V11", `"${n.id}" needs ${p.min === p.max ? p.min : `${p.min}–${p.max}`} path${p.max === 1 ? "" : "s"} into "${p.name}", found ${c}.`, n.id);
    }
    checkConfig(n, inCount(n.id), fwdIn.get(n.id)!, nodes, ctx, err);
  }

  // ---- V08, V09, V10: tools and gates ----
  for (const n of nodes.values()) {
    if (n.type === "market_stall") {
      if (n.config.gate !== "user") err("V08", `Market Stall "${n.id}" must have gate "user"; every outbound action asks you first.`, n.id);
      const tool = n.config.connector_tool;
      if (tool) {
        const cls = toolClass(tool);
        if (cls === null) err("V09", `Market Stall "${n.id}" uses "${tool}", which is not in the tool registry.`, n.id);
        else if (cls !== "write") err("V09", `Market Stall "${n.id}" uses "${tool}", which is classified ${cls}, not write.`, n.id);
      }
    }
    if (n.type === "plot" || n.type === "barn" || n.type === "inspector_hut") {
      for (const t of n.config.tools ?? []) {
        const cls = toolClass(t);
        if (cls !== "read") err("V10", `"${n.id}" lists the tool "${t}", which is ${cls === "write" ? "a write tool" : "not known to be read-only"}. Only read-only tools are allowed here.`, n.id);
      }
    }
  }

  // ---- V03: acyclic forward graph ----
  const order = topoOrder([...nodes.keys()], fwdOut);
  const acyclic = order.length === nodes.size;
  if (!acyclic) {
    const stuck = [...nodes.keys()].filter((id) => !order.includes(id));
    err("V03", `Paths form a cycle through ${stuck.join(", ")}. Only a channel from a Rain Gauge may point back.`, stuck[0]);
  }

  const reach = (from: string, dir: "down" | "up"): Set<string> => {
    const seen = new Set<string>([from]);
    const stack = [from];
    while (stack.length) {
      const cur = stack.pop()!;
      const next = dir === "down" ? fwdOut.get(cur)!.map((o) => o.to) : fwdIn.get(cur)!.map((i) => i.from);
      for (const x of next) {
        if (seen.has(x)) continue;
        seen.add(x);
        stack.push(x);
      }
    }
    return seen;
  };

  // ---- V02: terminals and reachability ----
  const terminals = [...nodes.values()].filter((n) => (n.type === "barn" || n.type === "market_stall") && fwdOut.get(n.id)!.length === 0).map((n) => n.id);
  if (!terminals.length) err("V02", "The farm has no end: it needs a Barn or Market Stall with nothing after it.");
  if (seed) {
    const fromSeed = reach(seed, "down");
    const toEnd = new Set<string>();
    for (const t of terminals) for (const x of reach(t, "up")) toEnd.add(x);
    for (const n of nodes.values()) {
      if (!fromSeed.has(n.id)) err("V02", `"${n.id}" is not connected to the Seed Shed.`, n.id);
      else if (terminals.length && !toEnd.has(n.id)) err("V02", `"${n.id}" leads nowhere: no path from it reaches a Barn or Market Stall.`, n.id);
    }
  }

  // ---- loops: V04–V07 ----
  const loops: PlanLoop[] = [];
  const dom = acyclic && seed ? dominators(order, seed, fwdIn) : null;
  const retries = new Map<string, number>();
  for (const c of channels) {
    const g = nodes.get(c.gauge)!;
    const t = nodes.get(c.target)!;
    if (g.type !== "rain_gauge" || c.fromPort !== "retry") {
      err("V04", `A channel must start at a Rain Gauge's retry port; this one starts at "${c.gauge}.${c.fromPort}". A loop without a gauge has no limit.`, c.gauge, c.index);
      continue;
    }
    retries.set(c.gauge, (retries.get(c.gauge) ?? 0) + 1);
    if (retries.get(c.gauge)! > 1) {
      err("V04", `Rain Gauge "${c.gauge}" sends back to more than one building.`, c.gauge, c.index);
      continue;
    }
    if ((t.type !== "plot" && t.type !== "long_table") || c.toPort !== "in") {
      err("V04", `A channel must end at the "in" port of a Plot or Long Table; "${c.target}.${c.toPort}" is a ${t.type}.`, c.gauge, c.index);
      continue;
    }
    if (dom && !dom.get(c.gauge)?.has(c.target)) {
      err("V04", `The channel from "${c.gauge}" goes back to "${c.target}", which is not on every path to the gauge.`, c.gauge, c.index);
      continue;
    }
    if (!acyclic) continue;
    const down = reach(c.target, "down");
    const up = reach(c.gauge, "up");
    const body = order.filter((id) => down.has(id) && up.has(id));
    loops.push({ gauge: c.gauge, target: c.target, body, maxIterations: g.type === "rain_gauge" ? g.config.max_iterations : 0 });
  }
  for (const n of nodes.values()) {
    if (n.type !== "rain_gauge") continue;
    const m = n.config.max_iterations;
    if (!Number.isInteger(m) || m < 1 || m > 3) err("V05", `Rain Gauge "${n.id}" must allow 1 to 3 iterations (it says ${m}). This loop has no proper limit.`, n.id);
  }
  for (let i = 0; i < loops.length; i++) {
    for (let j = i + 1; j < loops.length; j++) {
      const a = loops[i]!;
      const b = loops[j]!;
      const shared = a.body.filter((x) => b.body.includes(x));
      if (shared.length) {
        const nested = shared.length === Math.min(a.body.length, b.body.length);
        err("V06", `The loops through "${a.gauge}" and "${b.gauge}" ${nested ? "are nested" : "overlap"} (sharing ${shared.join(", ")}). Loops may not nest or overlap.`, b.gauge);
      }
    }
    for (const id of loops[i]!.body) {
      const t = nodes.get(id)!.type;
      if (t === "market_stall" || t === "crossroads") err("V07", `The loop through "${loops[i]!.gauge}" contains ${t === "market_stall" ? "a Market Stall" : "a Crossroads"} ("${id}"). Loops may not.`, id);
    }
  }

  // ---- V12: crossroads ----
  const branchGroups: PlanBranchGroup[] = [];
  for (const n of nodes.values()) {
    if (n.type !== "crossroads") continue;
    const ports = n.config.branches.map((b) => b.port);
    if (!n.config.default) err("V12", `Crossroads "${n.id}" needs a default branch.`, n.id);
    else if (!ports.includes(n.config.default)) err("V12", `Crossroads "${n.id}" defaults to "${n.config.default}", which is not one of its branches.`, n.id);
    for (const p of ports) {
      if (!fwdOut.get(n.id)!.some((o) => o.fromPort === p)) err("V12", `Branch "${p}" of Crossroads "${n.id}" is not connected.`, n.id);
    }
  }

  // ---- size limits (V13 part 1) ----
  if (nodes.size > MAX_NODES) err("V13", `The farm has ${nodes.size} buildings; the limit is ${MAX_NODES}.`);
  const stalls = [...nodes.values()].filter((n) => n.type === "market_stall").length;
  if (stalls > MAX_STALLS) err("V13", `The farm has ${stalls} Market Stalls; the limit is ${MAX_STALLS}.`);
  if (channels.length > MAX_LOOPS) err("V13", `The farm has ${channels.length} loops; the limit is ${MAX_LOOPS}.`);
  if (layout.limits.max_runs > RUN_CEILING) err("V13", `max_runs is ${layout.limits.max_runs}; the hard ceiling is ${RUN_CEILING}.`);

  const structural = issues.some((i) => i.level === "error" && ["V00", "V01", "V02", "V03", "V04", "V11"].includes(i.rule));
  if (structural || !seed) return { ok: false, layout, plan: null, issues };

  // ---- waves (§7.5 step 5) ----
  const wave = new Map<string, number>();
  for (const id of order) {
    const preds = fwdIn.get(id)!.map((i) => i.from);
    wave.set(id, id === seed ? 0 : 1 + Math.max(0, ...preds.map((p) => wave.get(p) ?? 0)));
  }
  const waves: string[][] = [];
  for (const id of order) (waves[wave.get(id)!] ??= []).push(id);

  // ---- Long Table expansion (§7.5 step 3) ----
  const tableSteps: PlanTableStep[] = [];
  for (const n of nodes.values()) {
    if (n.type !== "long_table") continue;
    const ins = fwdIn.get(n.id)!.filter((i) => i.port === "in");
    for (let r = 1; r <= Math.max(1, Math.min(2, n.config.rounds)); r++) {
      ins.forEach((inp, k) => tableSteps.push({ table: n.id, round: r, index: k + 1, from: inp.from, agent: nodeAgent(nodes.get(inp.from)!) }));
    }
  }

  // ---- runs and estimates (§7.5 steps 6–7) ----
  const roster = new Map((ctx.roster ?? []).map((r) => [r.id, r]));
  const planNodes: Record<string, PlanNode> = {};
  const loopOf = new Map<string, PlanLoop>();
  for (const l of loops) for (const id of l.body) loopOf.set(id, l);
  for (const id of order) {
    const n = nodes.get(id)!;
    const ins = fwdIn.get(id)!;
    const passThrough = n.type === "barn" && n.config.mode === "merge" && !n.config.piece && ins.length === 1;
    const runs = runsOf(n, ins.length, passThrough);
    const loop = loopOf.get(id);
    const worstRuns = runs * (loop ? 1 + Math.max(0, loop.maxIterations) : 1);
    planNodes[id] = {
      id,
      type: n.type,
      agent: nodeAgent(n),
      wave: wave.get(id)!,
      runs,
      worstRuns,
      passThrough,
      estimate: estimateNode(n, ins, nodes, roster, ctx.observed, runs),
    };
  }

  // Crossroads: worst case takes the most expensive branch, low the cheapest (§7.5 step 6).
  const exclusive = new Set<string>();
  const branchCost: { low: number; high: number; runs: number }[][] = [];
  for (const n of nodes.values()) {
    if (n.type !== "crossroads") continue;
    const per = n.config.branches.map((b) => {
      const starts = fwdOut.get(n.id)!.filter((o) => o.fromPort === b.port).map((o) => o.to);
      const set = new Set<string>();
      for (const s of starts) for (const x of reach(s, "down")) set.add(x);
      return { port: b.port, set };
    });
    const groups = per.map((p) => ({ port: p.port, nodes: [...p.set].filter((x) => per.every((q) => q === p || !q.set.has(x))) }));
    branchGroups.push({ crossroads: n.id, branches: groups.map((g) => ({ port: g.port, nodes: order.filter((o) => g.nodes.includes(o)) })) });
    branchCost.push(
      groups.map((g) => {
        for (const x of g.nodes) exclusive.add(x);
        return g.nodes.reduce(
          (a, x) => ({ low: a.low + planNodes[x]!.estimate.low * planNodes[x]!.runs, high: a.high + planNodes[x]!.estimate.high * planNodes[x]!.worstRuns, runs: a.runs + planNodes[x]!.worstRuns }),
          { low: 0, high: 0, runs: 0 },
        );
      }),
    );
  }
  let low = 0;
  let high = 0;
  let worstCaseRuns = 0;
  for (const p of Object.values(planNodes)) {
    if (exclusive.has(p.id)) continue;
    low += p.estimate.low * p.runs;
    high += p.estimate.high * p.worstRuns;
    worstCaseRuns += p.worstRuns;
  }
  for (const costs of branchCost) {
    if (!costs.length) continue;
    low += Math.min(...costs.map((c) => c.low));
    high += Math.max(...costs.map((c) => c.high));
    worstCaseRuns += Math.max(...costs.map((c) => c.runs));
  }
  const estimate = { low: round2(low), high: round2(high) };

  // ---- V13 part 2, V14 ----
  if (worstCaseRuns > Math.min(layout.limits.max_runs, RUN_CEILING)) {
    err("V13", `In the worst case this farm makes ${worstCaseRuns} agent runs; its limit is ${Math.min(layout.limits.max_runs, RUN_CEILING)}.`);
  }
  if (estimate.high > layout.limits.max_buckets) err("V14", `The worst-case estimate is ${estimate.high} buckets; the farm's limit is ${layout.limits.max_buckets}.`);

  // ---- warnings V15–V18 ----
  for (const n of nodes.values()) {
    if (n.type === "market_stall" && ![...reach(n.id, "up")].some((x) => nodes.get(x)!.type === "inspector_hut")) {
      warn("V15", `Nothing inspects the work before Market Stall "${n.id}" sends it.`, n.id);
    }
    if (n.type === "plot" && ![...reach(n.id, "down")].some((x) => ["barn", "market_stall"].includes(nodes.get(x)!.type))) {
      warn("V16", `The output of "${n.id}" reaches no Barn or Market Stall.`, n.id);
    }
  }
  waves.forEach((w, i) => {
    const working = w.filter((id) => (AGENT_NODE_TYPES as readonly NodeType[]).includes(nodes.get(id)!.type));
    if (working.length > MAX_WAVE_WIDTH) warn("V17", `Wave ${i} has ${working.length} working buildings; only ${MAX_WAVE_WIDTH} run at once, the rest queue.`, working[MAX_WAVE_WIDTH]);
  });
  const sigMemo = new Map<string, string>();
  const sig = (id: string): string => {
    if (sigMemo.has(id)) return sigMemo.get(id)!;
    const n = nodes.get(id)!;
    const s = `${n.type}:${canonicalJson(n.config)}>[${fwdOut
      .get(id)!
      .map((o) => `${o.fromPort}->${o.toPort}:${sig(o.to)}`)
      .sort()
      .join(",")}]`;
    sigMemo.set(id, s);
    return s;
  };
  for (const n of nodes.values()) {
    if (n.type !== "crossroads" || n.config.branches.length < 2) continue;
    const sigs = n.config.branches.map((b) =>
      fwdOut
        .get(n.id)!
        .filter((o) => o.fromPort === b.port)
        .map((o) => (terminals.includes(o.to) || fwdIn.get(o.to)!.length > 1 ? `=${o.to}` : sig(o.to)))
        .sort()
        .join("|"),
    );
    if (sigs.every((s) => s === sigs[0])) warn("V18", `Every branch of Crossroads "${n.id}" leads to the same work; the choice changes nothing.`, n.id);
  }

  const hasErrors = issues.some((i) => i.level === "error");
  const deep = Object.values(planNodes).filter((p) => p.runs > 0 && nodeTier(nodes.get(p.id)!, roster) === "deep").length;
  const plan: ExecutionPlan = {
    layoutHash: layoutHash(layout),
    waves,
    loops,
    branchGroups,
    tableSteps,
    worstCaseRuns,
    estimate,
    solo: soloEstimate(nodes.get(seed)!, ctx.observed),
    budget: defaultBudget(estimate.high),
    needsDialog: estimate.high > DIALOG_THRESHOLD || deep > 1,
    nodes: planNodes,
    inputs: Object.fromEntries(fwdIn),
    successors: Object.fromEntries([...fwdOut].map(([k, v]) => [k, [...new Set(v.map((o) => o.to))]])),
    terminals,
  };
  return { ok: !hasErrors, layout, plan: hasErrors ? null : plan, issues };
}

/** All validation issues for a layout (errors and warnings). */
export function validate(raw: unknown, ctx: CompileContext = {}): Issue[] {
  return compile(raw, ctx).issues;
}

const round2 = (x: number) => Math.round(x * 100) / 100;

function runsOf(n: LayoutNode, inputs: number, passThrough: boolean): number {
  switch (n.type) {
    case "plot":
    case "inspector_hut":
      return 1;
    case "barn":
      return passThrough ? 0 : 1;
    case "long_table":
      return Math.max(1, Math.min(2, n.config.rounds)) * inputs;
    case "market_stall":
      return 2;
    case "crossroads":
      return n.config.mode === "judge" ? 1 : 0;
    default:
      return 0;
  }
}

function nodeTier(n: LayoutNode, roster: Map<string, RosterEntry>): ModelTier {
  const m = "model" in n.config ? (n.config.model as string) : "standard";
  if (m === "auto") return roster.get(nodeAgent(n) ?? "")?.preferredTier ?? "standard";
  return (m as ModelTier) ?? "standard";
}

function nodeTools(n: LayoutNode, roster: Map<string, RosterEntry>): string[] {
  const listed = "tools" in n.config ? (n.config.tools as string[] | undefined) : undefined;
  const agent = nodeAgent(n);
  return (listed ?? (agent ? roster.get(agent)?.tools : undefined) ?? []).map(normaliseTool);
}

function seedTokens(seed: LayoutNode | undefined): number {
  if (!seed || seed.type !== "seed_shed") return 300;
  const notes = seed.config.brain_notes.length * 1_500 + Math.max(0, seed.config.brain_search.top_k) * 1_000;
  return 300 + Math.min(8_000, notes);
}

/** Tokens of what one input port brings in. */
function artifactTokens(from: LayoutNode | undefined, fromPort: string, nodes: Map<string, LayoutNode>): number {
  if (!from) return 0;
  switch (from.type) {
    case "seed_shed":
      return seedTokens(from);
    case "barn":
      return OUTPUT_EST.barn;
    case "inspector_hut":
      return fromPort === "out" ? OUTPUT_EST.inspector_hut : OUTPUT_EST.plot;
    default:
      void nodes;
      return OUTPUT_EST.plot;
  }
}

function estimateNode(
  n: LayoutNode,
  ins: PlanInput[],
  nodes: Map<string, LayoutNode>,
  roster: Map<string, RosterEntry>,
  observed: ObservedCosts | undefined,
  runs: number,
): Range {
  if (runs === 0) return { low: 0, high: 0 };
  const tier = nodeTier(n, roster);
  const obs = observedRange(observed?.[observedKey(n.type, nodeAgent(n), tier)]);
  if (obs) return { low: round2(obs.low), high: round2(obs.high) };
  const upstream = ins.reduce((a, i) => a + artifactTokens(nodes.get(i.from), i.fromPort, nodes), 0);
  const piece = "piece" in n.config && typeof n.config.piece === "string" ? tokensOf(n.config.piece) : 0;
  let input = SYSTEM_PROMPT_TOKENS + piece + upstream;
  let output: number = OUTPUT_EST.plot;
  const tools = nodeTools(n, roster);
  switch (n.type) {
    case "plot":
      if (n.config.board === "full") input += BOARD_DIGEST_TOKENS;
      break;
    case "barn":
      output = OUTPUT_EST.barn;
      break;
    case "inspector_hut":
      output = OUTPUT_EST.inspector_hut;
      break;
    case "long_table":
      // Per step: own piece plus the full board.
      input = SYSTEM_PROMPT_TOKENS + OUTPUT_EST.plot + BOARD_DIGEST_TOKENS;
      output = OUTPUT_EST.long_table;
      break;
    case "crossroads":
      output = OUTPUT_EST.judge;
      break;
    case "market_stall":
      output = (OUTPUT_EST.stall_prepare + OUTPUT_EST.stall_commit) / 2;
      break;
  }
  return mapRange(defaultRange(estimateRunBuckets({ inputTokens: input, outputTokens: output, tools, tier })), round2);
}

function soloEstimate(seed: LayoutNode, observed: ObservedCosts | undefined): Range {
  const obs = observedRange(observed?.[observedKey("plot", null, "standard")]);
  if (obs) return mapRange(obs, round2);
  return mapRange(defaultRange(estimateRunBuckets({ inputTokens: SYSTEM_PROMPT_TOKENS + 10 + seedTokens(seed), outputTokens: OUTPUT_EST.plot, tools: [], tier: "standard" })), round2);
}

const mapRange = (r: Range, f: (x: number) => number): Range => ({ low: f(r.low), high: f(r.high) });

function checkConfig(
  n: LayoutNode,
  inputs: number,
  ins: PlanInput[],
  nodes: Map<string, LayoutNode>,
  ctx: CompileContext,
  err: (rule: string, message: string, node?: string) => void,
): void {
  const roster = ctx.roster ? new Set(ctx.roster.map((r) => r.id)) : null;
  const agentOk = (a: string | undefined, what: string) => {
    if (!a) err("V11", `"${n.id}" needs a farmhand (${what}).`, n.id);
    else if (roster && !roster.has(a)) err("V11", `"${n.id}" names the farmhand "${a}", who is not on the roster.`, n.id);
  };
  const timeout = (t: number) => {
    if (t < 1 || t > 900) err("V11", `"${n.id}" has timeout_s ${t}; it must be 1–900.`, n.id);
  };
  switch (n.type) {
    case "seed_shed":
      if (n.config.brain_notes.length > 8) err("V11", `The Seed Shed pins ${n.config.brain_notes.length} notes; the limit is 8.`, n.id);
      if (n.config.brain_search.top_k < 0 || n.config.brain_search.top_k > 8) err("V11", "brain_search.top_k must be 0–8.", n.id);
      if (n.config.ask_user_fields.length > 4) err("V11", "A Seed Shed asks at most 4 questions.", n.id);
      break;
    case "plot":
      agentOk(n.config.agent, "agent");
      if (!n.config.piece.trim()) err("V11", `"${n.id}" needs a piece of work.`, n.id);
      if (n.config.piece.length > 2_000) err("V11", `The piece for "${n.id}" is ${n.config.piece.length} characters; the limit is 2,000.`, n.id);
      timeout(n.config.timeout_s);
      break;
    case "barn":
      agentOk(n.config.agent, "agent");
      if (n.config.min_inputs < 1 || (inputs > 0 && n.config.min_inputs > inputs)) err("V11", `Barn "${n.id}" wants min_inputs ${n.config.min_inputs} but has ${inputs} input${inputs === 1 ? "" : "s"}.`, n.id);
      if (n.config.piece && n.config.piece.length > 2_000) err("V11", `The piece for "${n.id}" is over 2,000 characters.`, n.id);
      timeout(n.config.timeout_s);
      break;
    case "inspector_hut":
      agentOk(n.config.agent, "agent");
      if (!n.config.angle?.trim()) err("V11", `Inspector's Hut "${n.id}" needs an angle (what it reviews for).`, n.id);
      if (n.config.rubric.length > 6) err("V11", `Inspector's Hut "${n.id}" has ${n.config.rubric.length} rubric lines; the limit is 6.`, n.id);
      timeout(n.config.timeout_s);
      break;
    case "rain_gauge": {
      if (n.config.condition === undefined) err("V11", `Rain Gauge "${n.id}" needs a condition.`, n.id);
      else for (const p of checkRule(n.config.condition)) err("V11", `Rain Gauge "${n.id}": ${p}`, n.id);
      break;
    }
    case "crossroads": {
      const b = n.config.branches;
      if (b.length < 2 || b.length > 4) err("V11", `Crossroads "${n.id}" needs 2–4 branches, found ${b.length}.`, n.id);
      if (new Set(b.map((x) => x.port)).size !== b.length) err("V11", `Crossroads "${n.id}" repeats a branch port.`, n.id);
      if (n.config.mode === "rule") {
        for (const x of b) if (x.when !== undefined) for (const p of checkRule(x.when)) err("V11", `Crossroads "${n.id}" branch ${x.port}: ${p}`, n.id);
      }
      break;
    }
    case "long_table":
      if (n.config.rounds < 1 || n.config.rounds > 2) err("V11", `Long Table "${n.id}" runs 1 or 2 rounds, not ${n.config.rounds}.`, n.id);
      for (const i of ins) {
        if (i.port === "in" && nodes.get(i.from)?.type !== "plot") err("V11", `Every seat at Long Table "${n.id}" must come from a Plot; "${i.from}" is a ${nodes.get(i.from)?.type}.`, n.id);
      }
      timeout(n.config.timeout_s);
      break;
    case "market_stall":
      if (!n.config.action?.trim()) err("V11", `Market Stall "${n.id}" needs an action in plain words.`, n.id);
      if (!n.config.connector_tool) err("V11", `Market Stall "${n.id}" needs a connector tool.`, n.id);
      break;
  }
}

function topoOrder(ids: string[], out: Map<string, { to: string }[]>): string[] {
  const indeg = new Map(ids.map((id) => [id, 0]));
  for (const id of ids) for (const o of out.get(id) ?? []) indeg.set(o.to, (indeg.get(o.to) ?? 0) + 1);
  const queue = ids.filter((id) => indeg.get(id) === 0);
  const res: string[] = [];
  while (queue.length) {
    const id = queue.shift()!;
    res.push(id);
    for (const o of out.get(id) ?? []) {
      indeg.set(o.to, indeg.get(o.to)! - 1);
      if (indeg.get(o.to) === 0) queue.push(o.to);
    }
  }
  return res;
}

/** Dominator sets over the forward DAG, from the Seed Shed. Nodes it cannot reach get no entry. */
function dominators(order: string[], seed: string, ins: Map<string, PlanInput[]>): Map<string, Set<string>> {
  const dom = new Map<string, Set<string>>();
  for (const id of order) {
    if (id === seed) {
      dom.set(id, new Set([id]));
      continue;
    }
    const preds = ins.get(id)!.map((i) => dom.get(i.from)).filter((d): d is Set<string> => !!d);
    if (!preds.length) continue;
    const inter = new Set([...preds[0]!].filter((x) => preds.every((p) => p.has(x))));
    inter.add(id);
    dom.set(id, inter);
  }
  return dom;
}

/** The part of a plan the browser shows. */
export function summarisePlan(p: ExecutionPlan): PlanSummary {
  return {
    layoutHash: p.layoutHash,
    waves: p.waves,
    loops: p.loops,
    worstCaseRuns: p.worstCaseRuns,
    estimate: p.estimate,
    solo: p.solo,
    budget: p.budget,
    needsDialog: p.needsDialog,
    nodes: Object.fromEntries(
      Object.values(p.nodes).map((n) => [n.id, { type: n.type, agent: n.agent, wave: n.wave, runs: n.runs, worstRuns: n.worstRuns, passThrough: n.passThrough, estimate: n.estimate }]),
    ),
  };
}
