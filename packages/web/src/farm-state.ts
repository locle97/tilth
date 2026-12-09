/**
 * Pure mapping from job state to what the farm scene shows. Kept free of
 * React and three.js so it can be unit-tested.
 *
 * M2: the scene draws whatever layout the job runs (design §5.1: grid
 * position is cosmetic), so places come from the layout's node `pos`, plus the
 * three fixed buildings every farm has.
 */
import { FIXED_TILES, type JobDetail, type Layout, type NodeRunView, type NodeType } from "@tilth/shared";
import { routeEdges } from "./build/routes.ts";

export type FixedPlace = "farmhouse" | "notice" | "tank";

/** Tile of each fixed building (16 × 12 grid). */
export const FIXED: Record<FixedPlace, [number, number]> = FIXED_TILES;

export const FIXED_LABELS: Record<FixedPlace, string> = {
  farmhouse: "Farmhouse (Brain)",
  notice: "Notice Board",
  tank: "Water Tank",
};

export const TYPE_LABELS: Record<NodeType, string> = {
  seed_shed: "Seed Shed",
  plot: "Plot",
  barn: "Barn",
  inspector_hut: "Inspector's Hut",
  crossroads: "Crossroads",
  rain_gauge: "Rain Gauge",
  long_table: "Long Table",
  market_stall: "Market Stall",
};

/** What a building shows. */
export type NodeLook = "idle" | "running" | "done" | "failed" | "skipped";

export interface SceneNode {
  id: string;
  type: NodeType;
  at: [number, number];
  label: string;
  look: NodeLook;
}

export interface SceneEdge {
  from: [number, number];
  to: [number, number];
  kind: "path" | "channel";
  /** Auto-routed polyline in tile coordinates, from `from` to `to`. */
  points: [number, number][];
  /** Index in `layout.edges`. */
  index: number;
}

export interface SceneHand {
  /** Farmhand id; one capsule per hand. */
  agent: string;
  /** Tile the hand walks to. */
  at: [number, number];
  working: boolean;
}

export interface FarmView {
  nodes: SceneNode[];
  edges: SceneEdge[];
  hands: SceneHand[];
  barnFull: boolean;
}

/** Where a farmhand stands: in front of the building, one tile down. */
export function standingTile([x, y]: [number, number]): [number, number] {
  return [x, Math.min(11, y + 1)];
}

/** Which layout node a run belongs to (Long Table steps are `<table>.r<round>.<seat>`). */
export function runNode(layout: Layout, r: NodeRunView): string {
  if (layout.nodes.some((n) => n.id === r.nodeId)) return r.nodeId;
  const owner = layout.nodes.find((n) => r.nodeId.startsWith(`${n.id}.`));
  return owner?.id ?? r.nodeId;
}

const currentRevision = (job: JobDetail) => Math.max(0, ...job.nodeRuns.map((r) => r.revision));

/** Runs of the current revision, or the revision-0 job if the node has not rerun. */
function runsOf(job: JobDetail, layout: Layout, node: string): NodeRunView[] {
  const all = job.nodeRuns.filter((r) => runNode(layout, r) === node);
  const rev = currentRevision(job);
  const mine = all.filter((r) => r.revision === rev);
  return mine.length ? mine : all;
}

export function nodeLook(job: JobDetail | null, layout: Layout, node: string): NodeLook {
  if (!job) return "idle";
  const runs = runsOf(job, layout, node);
  if (!runs.length) return "idle";
  if (runs.some((r) => r.status === "running" || r.status === "pending")) return "running";
  const last = runs[runs.length - 1]!;
  switch (last.status) {
    case "succeeded":
      return "done";
    case "skipped":
      return "skipped";
    case "failed":
    case "cancelled":
      return "failed";
    default:
      return "idle";
  }
}

export function farmView(job: JobDetail | null, layout: Layout | null): FarmView {
  if (!layout) return { nodes: [], edges: [], hands: [{ agent: "pip", at: standingTile(FIXED.farmhouse), working: false }], barnFull: false };
  const nodes: SceneNode[] = layout.nodes.map((n) => ({
    id: n.id,
    type: n.type,
    at: [n.pos[0], n.pos[1]],
    label: n.label ?? TYPE_LABELS[n.type],
    look: nodeLook(job, layout, n.id),
  }));
  const at = new Map(nodes.map((n) => [n.id, n.at]));
  const edges: SceneEdge[] = routeEdges(layout).map((r) => ({ from: r.points[0]!, to: r.points[r.points.length - 1]!, kind: r.kind, points: r.points, index: r.index }));

  // One capsule per farmhand. A hand that is running stands at its building;
  // the others wait at the last building they finished, or at the farmhouse.
  const hands = new Map<string, SceneHand>();
  if (job) {
    for (const r of job.nodeRuns) {
      if (!r.agent) continue;
      const node = at.get(runNode(layout, r));
      if (!node) continue;
      const working = r.status === "running";
      const prev = hands.get(r.agent);
      if (prev?.working && !working) continue;
      hands.set(r.agent, { agent: r.agent, at: standingTile(node), working });
    }
    const active = job.status === "running" || job.status === "planned" || job.status === "paused";
    if (!active) for (const h of hands.values()) h.working = false;
  }
  if (!hands.size) {
    const firstPlot = layout.nodes.find((n) => n.type === "plot");
    const agent = job?.agent ?? (firstPlot?.type === "plot" ? (firstPlot.config.agent ?? "pip") : "pip");
    hands.set(agent, { agent, at: standingTile(FIXED.farmhouse), working: false });
  }
  const barnFull = !!job?.deliverable || nodes.some((n) => n.type === "barn" && n.look === "done");
  return { nodes, edges, hands: [...hands.values()], barnFull };
}

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

function names(list: string[]): string {
  if (list.length <= 1) return list.join("");
  return `${list.slice(0, -1).join(", ")} and ${list[list.length - 1]}`;
}

/** One-line status for the top of the screen. */
export function statusLine(job: JobDetail | null): string {
  if (!job) return "The farm is idle. Pick a Blueprint, type a task and press Start.";
  const layout = job.layout;
  const rev = currentRevision(job);
  const revText = rev > 0 ? ` (revision ${rev})` : "";
  switch (job.status) {
    case "planned":
      return "The farmhands are heading out.";
    case "running": {
      const running = job.nodeRuns.filter((r) => r.status === "running");
      if (!running.length) return `Working${revText}.`;
      const seed = running.find((r) => r.nodeType === "seed_shed");
      if (seed && running.length === 1) return "Gathering notes from the Brain.";
      const label = (r: NodeRunView) => {
        const node = layout?.nodes.find((n) => n.id === (layout ? runNode(layout, r) : r.nodeId));
        return node?.label ?? (node ? TYPE_LABELS[node.type] : r.nodeId);
      };
      const parts = running
        .filter((r) => r.agent)
        .map((r) => `${cap(r.agent!)} at ${label(r)}${r.attempt > 1 ? ` (attempt ${r.attempt})` : ""}${r.iteration > 0 ? ` (pass ${r.iteration + 1})` : ""}`);
      return parts.length ? `${names(parts)}${revText}.` : `Working${revText}.`;
    }
    case "paused":
      if (job.pauseReason === "usage_limit")
        return `Paused: your Claude usage limit was reached${job.resetsAt ? ` (resets ${new Date(job.resetsAt).toLocaleString()})` : ""}. Resume when it resets.`;
      if (job.pauseReason === "budget_cap") return "Paused at the budget cap. Raise the cap, finish with what exists, or cancel.";
      if (job.pauseReason === "ask_user") return "Paused: the quality gate was not met. Resume to accept the work as it is, or cancel.";
      return "Paused.";
    case "delivered":
      return `The piece is in the barn${revText}. Accept it, or ask for a revision.`;
    case "done_partial":
      return `A partial result is in the barn${revText}. Accept it as it is, or ask for a revision.`;
    case "done":
      return "Accepted and filed in your Brain.";
    case "failed":
      return `The job failed: ${job.error ?? "unknown error"}`;
    case "cancelled":
      return "Cancelled.";
  }
}

