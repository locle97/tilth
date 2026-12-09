import { describe, expect, it } from "vitest";
import { parseLayout, starterBlueprint, type JobDetail, type Layout, type NodeRunView } from "@tilth/shared";
import { FIXED, farmView, nodeLook, standingTile, statusLine } from "../src/farm-state.ts";

const usage = { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, buckets: 0 };
const bp = (id: string): Layout => {
  const r = parseLayout(starterBlueprint(id));
  if (!r.ok) throw new Error(id);
  return r.layout;
};
const solo = bp("bp_solo");
const split = bp("bp_split_merge");
const mc = bp("bp_maker_checkers");

let seq = 0;
const run = (nodeId: string, status: NodeRunView["status"], extra: Partial<NodeRunView> = {}): NodeRunView => ({
  id: `r${seq++}`,
  nodeId,
  nodeType: null,
  iteration: 0,
  revision: 0,
  attempt: 1,
  waveStep: null,
  meta: {},
  agent: nodeId === "seed" || nodeId === "barn" ? null : "pip",
  modelTier: null,
  status,
  usage,
  toolCalls: [],
  error: null,
  startedAt: null,
  finishedAt: null,
  ...extra,
});
const job = (status: JobDetail["status"], nodeRuns: NodeRunView[], layout: Layout = solo, extra: Partial<JobDetail> = {}): JobDetail => ({
  id: "j",
  task: "t",
  agent: "pip",
  blueprintId: layout.id,
  blueprintName: layout.name,
  status,
  pauseReason: null,
  folder: "Jobs/x",
  createdAt: "",
  finishedAt: null,
  usage,
  revisions: 0,
  budget: 10,
  estimate: null,
  layout,
  plan: null,
  messages: [],
  partial: null,
  error: null,
  resetsAt: null,
  nodeRuns,
  artifacts: [],
  loadedNotes: [],
  revisionNotes: [],
  deliverable: null,
  acceptedPath: null,
  ...extra,
});

describe("farm view", () => {
  it("shows a Blueprint preview with one hand at the farmhouse when there is no job", () => {
    const v = farmView(null, split);
    expect(v.nodes.map((n) => n.id)).toEqual(["seed", "facts", "notes", "options", "barn"]);
    expect(v.nodes.every((n) => n.look === "idle")).toBe(true);
    expect(v.hands).toHaveLength(1);
    expect(v.hands[0]!.at).toEqual(standingTile(FIXED.farmhouse));
  });

  it("draws paths brown and the loop's retry channel blue", () => {
    const v = farmView(null, mc);
    expect(v.edges.filter((e) => e.kind === "channel")).toHaveLength(1);
    const ch = v.edges.find((e) => e.kind === "channel")!;
    expect(ch.from).toEqual(mc.nodes.find((n) => n.id === "gauge")!.pos);
    expect(ch.to).toEqual(mc.nodes.find((n) => n.id === "maker")!.pos);
  });

  it("puts one working capsule per running farmhand at its building", () => {
    const runs = [run("seed", "succeeded"), run("facts", "running", { agent: "wren" }), run("notes", "running", { agent: "tansy" }), run("options", "pending", { agent: "pip" })];
    const v = farmView(job("running", runs, split), split);
    const wren = v.hands.find((h) => h.agent === "wren")!;
    expect(wren).toMatchObject({ working: true, at: standingTile(split.nodes.find((n) => n.id === "facts")!.pos) });
    expect(v.hands.find((h) => h.agent === "tansy")!.working).toBe(true);
    expect(v.nodes.find((n) => n.id === "seed")!.look).toBe("done");
    expect(v.nodes.find((n) => n.id === "options")!.look).toBe("running");
    expect(v.nodes.find((n) => n.id === "barn")!.look).toBe("idle");
  });

  it("follows the current revision and marks failures and skips", () => {
    const runs = [run("seed", "succeeded"), run("plot", "succeeded"), run("barn", "succeeded"), run("plot", "running", { revision: 1 })];
    expect(nodeLook(job("running", runs), solo, "plot")).toBe("running");
    expect(nodeLook(job("running", runs), solo, "seed")).toBe("done");
    expect(nodeLook(job("failed", [run("seed", "succeeded"), run("plot", "failed")]), solo, "plot")).toBe("failed");
    expect(nodeLook(job("done_partial", [run("facts", "skipped")], split), split, "facts")).toBe("skipped");
  });

  it("files Long Table steps under the table", () => {
    const huddle = bp("bp_huddle");
    expect(nodeLook(job("running", [run("table.r1.facts", "running")], huddle), huddle, "table")).toBe("running");
  });
});

describe("status line", () => {
  it("names who is working where", () => {
    const runs = [run("seed", "succeeded"), run("facts", "running", { agent: "wren" }), run("notes", "running", { agent: "tansy", attempt: 2 })];
    expect(statusLine(job("running", runs, split))).toBe("Wren at Facts and Tansy at What we know (attempt 2).");
    const revising = job("running", [run("seed", "succeeded"), run("plot", "succeeded"), run("plot", "running", { revision: 1 })]);
    expect(statusLine(revising)).toMatch(/^Pip at .* \(revision 1\)\.$/);
  });

  it("says plainly why a job paused or is partial", () => {
    expect(statusLine(job("paused", [], solo, { pauseReason: "usage_limit" }))).toMatch(/usage limit/);
    expect(statusLine(job("paused", [], solo, { pauseReason: "budget_cap" }))).toMatch(/budget cap/);
    expect(statusLine(job("done_partial", []))).toMatch(/partial result/);
  });
});
