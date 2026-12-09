import { describe, expect, it } from "vitest";
import { STARTER_BLUEPRINTS, parseLayout, type JobDetail, type Layout, type NodeRunView, type NodeType } from "@tilth/shared";
import { crewFeed, fieldView, namesFrom, partName } from "../src/watch/field-state.ts";

const layoutOf = (id: string) => (parseLayout(STARTER_BLUEPRINTS.find((b) => (b as { id: string }).id === id)) as { layout: Layout }).layout;
const names = namesFrom([
  { id: "tansy", name: "Tansy", role: "writer", skills: [], tools: [], preferredTier: "standard", rules: [], warnings: [] },
  { id: "fitch", name: "Fitch", role: "fact-checker", skills: [], tools: [], preferredTier: "standard", rules: [], warnings: [] },
]);

let seq = 0;
function run(nodeId: string, nodeType: NodeType, agent: string | null, status: NodeRunView["status"], iteration = 0, meta: Record<string, unknown> = {}): NodeRunView {
  seq++;
  const ts = new Date(Date.UTC(2026, 11, 9, 10, 0, seq)).toISOString();
  return {
    id: `r${seq}`,
    nodeId,
    nodeType,
    iteration,
    revision: 0,
    attempt: 1,
    waveStep: null,
    meta,
    agent,
    modelTier: "standard",
    status,
    usage: { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, buckets: 0 },
    toolCalls: [],
    error: null,
    startedAt: ts,
    finishedAt: status === "running" || status === "pending" ? null : ts,
  };
}

function job(layout: Layout, runs: NodeRunView[], status: JobDetail["status"] = "running"): JobDetail {
  return {
    id: "j",
    task: "Write the newsletter",
    agent: "tansy",
    blueprintId: layout.id,
    blueprintName: layout.name,
    status,
    pauseReason: null,
    folder: "Jobs/x",
    createdAt: "2026-12-09T09:59:00.000Z",
    finishedAt: null,
    usage: { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, buckets: 0.4 },
    revisions: 0,
    budget: 20,
    estimate: null,
    layout,
    plan: { layoutHash: "", waves: [], loops: [{ gauge: "gauge", target: "maker", body: ["maker", "clarity", "facts", "gauge"], maxIterations: 2 }], worstCaseRuns: 10, estimate: { low: 1, high: 2 }, solo: { low: 1, high: 1 }, budget: 20, needsDialog: false, nodes: {} },
    messages: [],
    partial: null,
    error: null,
    resetsAt: null,
    nodeRuns: runs,
    artifacts: [],
    loadedNotes: [],
    revisionNotes: [],
    deliverable: null,
    acceptedPath: null,
  };
}

describe("the goal field (TIL-200, TIL-201)", () => {
  const l = layoutOf("bp_maker_checkers");
  const rowsAt = (runs: NodeRunView[], status?: JobDetail["status"]) => Object.fromEntries(fieldView(job(l, runs, status), l, names).rows.map((r) => [r.agent, r]));

  it("one row per farmer, lead last, all seeds before the work starts", () => {
    const v = fieldView(null, l, names, "Goal");
    expect(v.rows.map((r) => r.agent)).toEqual(["tansy", "juniper", "fitch", "foreman"]);
    expect(v.rows.every((r) => r.stage === "seeds")).toBe(true);
    expect(v.state).toBe("idle");
    expect(v.rows[3]!.status).toBe("combines it all at the end");
  });

  it("a row grows while its farmer works and ripens when done; the checkers get a crate", () => {
    const working = rowsAt([run("seed", "seed_shed", null, "succeeded"), run("maker", "plot", "tansy", "running")]);
    expect(working.tansy!.stage).toBe("growing");
    expect(working.tansy!.status).toBe("working on the piece");
    const done = rowsAt([run("seed", "seed_shed", null, "succeeded"), run("maker", "plot", "tansy", "succeeded"), run("facts", "inspector_hut", "fitch", "running")]);
    expect(done.tansy!.stage).toBe("ripe");
    expect(done.juniper!.crateFrom).toEqual(["Tansy"]);
    expect(done.fitch!.checking).toBe("tansy");
    expect(done.fitch!.status).toBe("checking Tansy's row");
    // The lead's crate waits until the check is happy.
    expect(done.foreman!.crateFrom).toEqual([]);
  });

  it("a send-back shrinks the checked row and starts the next try", () => {
    const before = [
      run("maker", "plot", "tansy", "succeeded"),
      run("clarity", "inspector_hut", "juniper", "succeeded", 0, { review: { score: 3, verdict: "revise", blocking: 1 } }),
      run("facts", "inspector_hut", "fitch", "succeeded", 0, { review: { score: 3, verdict: "revise", blocking: 1, issues: ["2 claims have no source"] } }),
    ];
    expect(rowsAt(before).tansy!.growth).toBe(1);
    const after = rowsAt([...before, run("gauge", "rain_gauge", null, "succeeded", 0, { outcome: "retry" })]);
    expect(after.tansy!.growth).toBe(0);
    expect(after.tansy!.status).toBe("sent back, 2nd try next");
    expect(after.fitch!.stage).toBe("seeds");
    const retrying = rowsAt([...before, run("gauge", "rain_gauge", null, "succeeded", 0, { outcome: "retry" }), run("maker", "plot", "tansy", "running", 1)]);
    expect(retrying.tansy!.status).toBe("working on the piece, 2nd try");
  });

  it("the harvest: every row ripe, the field ready, the feed tells the story in sentences", () => {
    const runs = [
      run("seed", "seed_shed", null, "succeeded"),
      run("maker", "plot", "tansy", "succeeded"),
      run("clarity", "inspector_hut", "juniper", "succeeded", 0, { review: { score: 3, verdict: "revise", blocking: 1 } }),
      run("facts", "inspector_hut", "fitch", "succeeded", 0, { review: { score: 3, verdict: "revise", blocking: 1, issues: ["2 claims have no source"] } }),
      run("gauge", "rain_gauge", null, "succeeded", 0, { outcome: "retry" }),
      run("maker", "plot", "tansy", "succeeded", 1),
      run("clarity", "inspector_hut", "juniper", "succeeded", 1, { review: { score: 5, verdict: "pass", blocking: 0 } }),
      run("facts", "inspector_hut", "fitch", "succeeded", 1, { review: { score: 4, verdict: "pass", blocking: 0 } }),
      run("gauge", "rain_gauge", null, "succeeded", 1, { outcome: "pass" }),
      run("barn", "barn", "foreman", "succeeded"),
    ];
    const v = fieldView(job(l, runs, "delivered"), l, names);
    expect(v.state).toBe("harvest");
    expect(v.sign).toBe("Ready to harvest");
    expect(v.rows.every((r) => r.stage === "ripe")).toBe(true);
    const feed = crewFeed(job(l, runs, "delivered"), names);
    expect(feed.map((e) => `${e.from}${e.to ? ` → ${e.to}` : ""}: ${e.text}`)).toEqual([
      "Foreman: The crew is heading out to the field.",
      "Tansy → Juniper, Fitch: The piece is ready.",
      "Juniper → Tansy: Not yet (3 of 5). Sending it back.",
      "Fitch → Tansy: Not yet (3 of 5): 2 claims have no source. Sending it back.",
      "Tansy → Juniper, Fitch: The piece is ready (try 2).",
      "Juniper → Tansy: Looks good (5 of 5).",
      "Fitch → Tansy: Looks good (4 of 5).",
      "Foreman → you: Harvest is ready, used 4k tokens.",
    ]);
  });

  it("a failed run wilts its row with the reason", () => {
    const r = run("maker", "plot", "tansy", "failed");
    r.error = "The farmer handed in nothing.";
    expect(rowsAt([r], "failed").tansy!.stage).toBe("wilted");
    expect(rowsAt([r], "failed").tansy!.status).toBe("couldn't finish: The farmer handed in nothing.");
  });

  it("Talk it over: each seat's revision counts on that farmer's row", () => {
    const h = layoutOf("bp_huddle");
    const runs = [run("facts", "plot", "wren", "succeeded"), run("notes", "plot", "pip", "succeeded"), run("options", "plot", "tansy", "succeeded"), run("table.r1.1", "long_table", "wren", "succeeded")];
    const rows = Object.fromEntries(fieldView(job(h, runs), h, names).rows.map((r) => [r.agent, r]));
    expect(rows.wren!.stage).toBe("ripe");
    expect(rows.pip!.units).toBe(2);
    expect(rows.pip!.growth).toBe(0.5);
  });

  it("plain names for every part, never a building name", () => {
    const parts = ["seed", "maker", "clarity", "facts", "gauge", "barn", "gauge.repair"].map((id) => partName(l, id, names));
    expect(parts).toEqual(["Gathering your notes", "The piece", "Juniper checks for clarity and tone", "Fitch checks for factual accuracy", "Good enough?", "Put it together", "Good enough?"]);
  });
});
