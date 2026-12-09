import { describe, expect, it } from "vitest";
import type { JobDetail, NodeRunView } from "@tilth/shared";
import { farmView, statusLine } from "../src/farm-state.ts";

const usage = { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, buckets: 0 };
const run = (nodeId: NodeRunView["nodeId"], status: NodeRunView["status"], iteration = 0, attempt = 1): NodeRunView => ({
  id: `${nodeId}${iteration}${attempt}`, nodeId, iteration, attempt, agent: nodeId === "plot" ? "pip" : null, modelTier: null, status, usage, toolCalls: [], error: null, startedAt: null, finishedAt: null,
});
const job = (status: JobDetail["status"], nodeRuns: NodeRunView[], extra: Partial<JobDetail> = {}): JobDetail => ({
  id: "j", task: "t", agent: "pip", status, pauseReason: null, folder: "Jobs/x", createdAt: "", finishedAt: null, usage, revisions: 0,
  error: null, resetsAt: null, nodeRuns, artifacts: [], loadedNotes: [], revisionNotes: [], deliverable: null, acceptedPath: null, ...extra,
});

describe("farm view", () => {
  it("idles at the farmhouse with no job", () => {
    expect(farmView(null).target).toBe("farmhouse");
  });
  it("follows the job along the layout", () => {
    expect(farmView(job("running", [run("seed", "running")]))).toMatchObject({ target: "seed", working: true });
    expect(farmView(job("running", [run("seed", "succeeded"), run("plot", "running")]))).toMatchObject({ target: "plot", working: true, plot: "growing" });
    expect(farmView(job("running", [run("seed", "succeeded"), run("plot", "succeeded"), run("barn", "running")]))).toMatchObject({ target: "barn", carrying: true, plot: "crop" });
    expect(farmView(job("delivered", [run("seed", "succeeded"), run("plot", "succeeded"), run("barn", "succeeded")]))).toMatchObject({ target: "barn", barnFull: true });
    expect(farmView(job("done", []))).toMatchObject({ target: "farmhouse" });
  });
  it("shows a wilted plot on failure and a growing one during a revision", () => {
    expect(farmView(job("failed", [run("seed", "succeeded"), run("plot", "failed")])).plot).toBe("wilted");
    const revising = job("running", [run("seed", "succeeded"), run("plot", "succeeded"), run("barn", "succeeded"), run("plot", "running", 1)]);
    expect(farmView(revising)).toMatchObject({ target: "plot", plot: "growing" });
    expect(statusLine(revising)).toBe("Pip is working the plot (revision 1).");
  });
  it("says plainly when the usage limit paused the job", () => {
    expect(statusLine(job("paused", [], { pauseReason: "usage_limit" }))).toMatch(/usage limit/);
    expect(statusLine(job("running", [run("seed", "succeeded"), run("plot", "failed"), run("plot", "running", 0, 2)]))).toBe("Pip is working the plot, attempt 2.");
  });
});
