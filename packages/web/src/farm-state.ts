/**
 * Pure mapping from job state to what the farm scene shows. Kept free of
 * React and three.js so it can be unit-tested.
 */
import type { JobDetail, NodeRunStatus, SoloNodeId } from "@tilth/shared";

export type Place = "farmhouse" | "notice" | "tank" | SoloNodeId;

/** Tile of each building (16 × 12 grid). Grid position is cosmetic (design §5.1). */
export const PLACES: Record<Place, [number, number]> = {
  farmhouse: [1, 1],
  notice: [4, 1],
  tank: [14, 1],
  seed: [2, 7],
  plot: [7, 7],
  barn: [12, 7],
};

/** Where the farmhand stands: in front of the building, one tile down. */
export function standingTile(p: Place): [number, number] {
  const [x, y] = PLACES[p];
  return [x, Math.min(11, y + 1)];
}

export interface FarmView {
  /** Where the farmhand is heading. */
  target: Place;
  /** True while a run is in progress at the target (work animation). */
  working: boolean;
  /** Carrying a crate (the piece is done and going to, or waiting at, the barn). */
  carrying: boolean;
  plot: "soil" | "growing" | "crop" | "wilted";
  barnFull: boolean;
  seedLit: boolean;
}

const latest = (job: JobDetail, node: SoloNodeId): NodeRunStatus | null => {
  const runs = job.nodeRuns.filter((r) => r.nodeId === node);
  const top = Math.max(-1, ...runs.map((r) => r.iteration));
  const mine = runs.filter((r) => r.iteration === top);
  return mine.length ? mine[mine.length - 1]!.status : null;
};

export function farmView(job: JobDetail | null): FarmView {
  const idle: FarmView = { target: "farmhouse", working: false, carrying: false, plot: "soil", barnFull: false, seedLit: false };
  if (!job) return idle;
  const seed = latest(job, "seed");
  const iter = Math.max(0, ...job.nodeRuns.map((r) => r.iteration));
  const plotRuns = job.nodeRuns.filter((r) => r.nodeId === "plot" && r.iteration === iter);
  const plot = plotRuns.length ? plotRuns[plotRuns.length - 1]!.status : null;
  const barnDone = job.nodeRuns.some((r) => r.nodeId === "barn" && r.iteration === iter && r.status === "succeeded");
  const plotLook: FarmView["plot"] = plot === "succeeded" ? "crop" : plot === "running" || plot === "pending" ? "growing" : plot === "failed" || plot === "cancelled" ? "wilted" : "soil";
  const base = { ...idle, plot: plotLook, barnFull: barnDone || !!job.deliverable, seedLit: seed === "succeeded" };

  switch (job.status) {
    case "planned":
      return { ...base, target: "seed" };
    case "running":
      if (seed !== "succeeded") return { ...base, target: "seed", working: seed === "running" };
      if (plot !== "succeeded") return { ...base, target: "plot", working: plot === "running" };
      return { ...base, target: "barn", carrying: true, working: false };
    case "paused":
      return { ...base, target: "plot", plot: plotLook === "growing" ? "growing" : plotLook };
    case "delivered":
      return { ...base, target: "barn", carrying: false, barnFull: true };
    case "failed":
    case "cancelled":
      return { ...base, target: "plot", plot: plot === "succeeded" ? "crop" : "wilted" };
    case "done":
      return { ...base, target: "farmhouse", barnFull: true };
  }
}

/** One-line status for the top of the screen. */
export function statusLine(job: JobDetail | null): string {
  if (!job) return "The farm is idle. Type a task to start.";
  const who = job.agent[0]!.toUpperCase() + job.agent.slice(1);
  const iter = Math.max(0, ...job.nodeRuns.map((r) => r.iteration));
  const rev = iter > 0 ? ` (revision ${iter})` : "";
  switch (job.status) {
    case "planned":
      return `${who} is heading to the seed shed.`;
    case "running": {
      const v = farmView(job);
      if (v.target === "seed") return `${who} is gathering notes from the Brain.`;
      if (v.target === "plot") {
        const attempts = job.nodeRuns.filter((r) => r.nodeId === "plot" && r.iteration === iter).length;
        return `${who} is working the plot${rev}${attempts > 1 ? `, attempt ${attempts}` : ""}.`;
      }
      return `${who} is carrying the piece to the barn.`;
    }
    case "paused":
      return job.pauseReason === "usage_limit"
        ? `Paused: your Claude usage limit was reached${job.resetsAt ? ` (resets ${new Date(job.resetsAt).toLocaleString()})` : ""}. Resume when it resets.`
        : "Paused.";
    case "delivered":
      return `${who} brought the piece to the barn${rev}. Accept it, or ask for a revision.`;
    case "done":
      return "Accepted and filed in your Brain.";
    case "failed":
      return `The job failed: ${job.error ?? "unknown error"}`;
    case "cancelled":
      return "Cancelled.";
  }
}
