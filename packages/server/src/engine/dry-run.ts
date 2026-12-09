/**
 * Dry run, "Walk the fields" (design §5.3): the layout runs on the real wave
 * engine with the mock runner, so the order, loops, notes and partial results
 * are exactly what a real job would do, but no model is ever called.
 *
 * Everything happens in a throwaway farm: a temp Brain holding a copy of the
 * owner's farmhands and farm rules, an in-memory database, and a MockRunner
 * that answers at once with zero usage. The owner's Brain and job list are
 * never touched. Rain Gauges follow the owner's choice ("satisfied on pass 2")
 * instead of their rules, which stands in for "branches chosen by the user".
 */
import { cp, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { plainFlag, summarisePlan, type DryRunBody, type DryRunResult, type DryRunStep, type Layout, type NodeRunView, type RunRequest } from "@tilth/shared";
import { Brain } from "../brain/brain.ts";
import { NotesIndex } from "../brain/notes-index.ts";
import { Store } from "../db/store.ts";
import { seedStarterFarm } from "../farm/farmhands.ts";
import { MockRunner, type MockScript } from "../runners/mock-runner.ts";
import { Farm } from "./farm.ts";

export const DRY_RUN_TASK = "Dry run: walk the fields";
const DEADLINE_MS = 15_000;
const ZERO = { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 };

function ownerOf(layout: Layout, nodeId: string): string {
  if (layout.nodes.some((n) => n.id === nodeId)) return nodeId;
  return layout.nodes.find((n) => nodeId.startsWith(`${n.id}.`))?.id ?? nodeId;
}

export async function dryRun(owner: Brain, body: DryRunBody): Promise<DryRunResult> {
  const t0 = Date.now();
  const dir = await mkdtemp(join(tmpdir(), "tilth-dry-"));
  const brain = new Brain(join(dir, "Brain"));
  let store: Store | null = null;
  try {
    await brain.ensureLayout();
    // The owner's farmhands and farm rules, so prompts, rosters and tools match the real farm.
    for (const sub of ["Hands", "Farm"]) await cp(join(owner.root, sub), join(brain.root, sub), { recursive: true, force: true }).catch(() => {});
    await seedStarterFarm(brain);
    store = new Store(":memory:");
    const index = new NotesIndex(store.db, brain.root);
    const db = store;

    let planLayout: Layout | null = null;
    let successors: Record<string, string[]> = {};
    const agentOf = new Map<string, string | null>();
    const responder = (req: RunRequest): MockScript => {
      const run = db.listJobs(1)[0] ? db.nodeRuns(db.listJobs(1)[0]!.id).find((r) => r.id === req.runId) : undefined;
      const node = run && planLayout ? ownerOf(planLayout, run.nodeId) : null;
      if (/review contract/.test(req.systemPrompt)) {
        return { delayMs: 0, usage: ZERO, text: `Dry-run review of ${node ?? "the piece"}.\n\n{"score": 4, "verdict": "pass", "blocking": 0, "issues": []}` };
      }
      const lines = [`# Dry run: ${node ?? "a piece"}`, "", "*(Walk the fields: no model was called.)*"];
      // Each Plot leaves one note for the next farmhand downstream, to show where notes land.
      if (run && node && run.nodeType === "plot" && run.iteration === 0) {
        const seen = new Set<string>();
        const queue = [...(successors[node] ?? [])];
        let to: string | null = null;
        while (queue.length && !to) {
          const n = queue.shift()!;
          if (seen.has(n)) continue;
          seen.add(n);
          const a = agentOf.get(n);
          if (a && a !== run.agent) to = a;
          else queue.push(...(successors[n] ?? []));
        }
        if (to) lines.push("", `@${to}: a note from ${run.agent} at ${node}`);
      }
      return { delayMs: 0, usage: ZERO, text: lines.join("\n") };
    };
    const runner = new MockRunner({ responder });
    const gauges = body.gauges ?? {};
    const farm = new Farm({
      store,
      brain,
      index,
      runner,
      retryDelayMs: 0,
      concurrency: 4,
      gaugeOverride: (g, it) => {
        const passOn = Number.isInteger(gauges[g]) ? gauges[g]! : 1;
        return passOn > 0 && it + 1 >= passOn;
      },
    });

    const check = await farm.checkLayout(body.layout);
    if (!check.ok || !check.plan || !check.layout) {
      return { ok: false, issues: check.issues, plan: check.plan ? summarisePlan(check.plan) : null, steps: [], messages: [], outcome: "failed", outcomeNote: "The plan has problems to fix first.", tokens: 0, elapsedMs: Date.now() - t0 };
    }
    planLayout = check.layout;
    const gaugeIds = new Set(check.layout.nodes.filter((n) => n.type === "rain_gauge").map((n) => n.id));
    for (const g of Object.keys(gauges)) {
      if (!gaugeIds.has(g)) check.issues.push({ rule: "dry-run", level: "warning", message: `No check called "${g}" in this plan, so that choice was ignored.` });
    }
    successors = check.plan.successors;
    for (const n of check.layout.nodes) agentOf.set(n.id, check.plan.nodes[n.id]?.agent ?? null);

    const id = await farm.createJob(DRY_RUN_TASK, undefined, { layout: check.layout, budget: 100 });
    const notes: Record<string, string> = {};
    for (let guard = 0; guard < 6; guard++) {
      await Promise.race([farm.idle(), new Promise((r) => setTimeout(r, DEADLINE_MS))]);
      const row = store.jobRow(id)!;
      if (row.status === "paused" && row.pauseReason === "ask_user") {
        notes.ask = "A check ran out of tries and would stop to ask you; the practice run answered \"accept as it is\".";
        await farm.resume(id);
        continue;
      }
      if (row.status === "paused") {
        await farm.cancel(id);
        notes.paused = `The job would pause (${row.pauseReason}).`;
      }
      break;
    }
    const job = (await farm.job(id))!;
    const runs = job.nodeRuns.filter((r) => r.nodeType !== "seed_shed" || r.status !== "pending");
    const label = (nodeId: string) => {
      const n = check.layout!.nodes.find((x) => x.id === ownerOf(check.layout!, nodeId));
      const seat = /\.r(\d+)\.(\d+)$/.exec(nodeId);
      const byType: Record<string, string> = { seed_shed: "Gathering your notes", plot: "The work", inspector_hut: "The check", rain_gauge: "Good enough?", long_table: "Talk it over", barn: "Put it together" };
      const base = n?.label ?? (n ? (byType[n.type] ?? n.id) : nodeId);
      return seat ? `${base}, round ${seat[1]}, seat ${seat[2]}` : base;
    };
    const noteOf = (r: NodeRunView): string | null => {
      const m = r.meta;
      if (r.nodeType === "rain_gauge") {
        if (m.outcome === "retry") return "sent the work back";
        if (m.outcome === "pass") return "satisfied, passed it on";
        if (m.outcome === "exhausted") return "out of passes: delivered with a quality flag";
        if (m.outcome === "ask_user") return "out of passes: would ask you";
        return r.error;
      }
      if (r.status === "skipped") return typeof m.reason === "string" ? m.reason : (r.error ?? "skipped");
      if (m.passThrough) return "passed the piece straight through";
      return r.error;
    };
    const steps: DryRunStep[] = runs
      .map((r) => ({
        step: r.waveStep ?? 0,
        wave: check.plan!.nodes[ownerOf(check.layout!, r.nodeId)]?.wave ?? 0,
        node: r.nodeId,
        label: label(r.nodeId),
        type: r.nodeType,
        agent: r.agent,
        iteration: r.iteration,
        status: r.status,
        note: noteOf(r),
      }))
      .sort((a, b) => a.step - b.step || a.wave - b.wave);
    const tokens = job.usage.inputTokens + job.usage.outputTokens + job.usage.cacheReadTokens + job.usage.cacheWriteTokens;
    const outcomeNote =
      job.status === "delivered"
        ? "The lead would put it together and the harvest would be ready."
        : job.status === "done_partial"
          ? `A partial harvest would be ready${job.partial?.flags.length ? ` (${job.partial.flags.map(plainFlag).join("; ")})` : ""}${job.partial?.missing.length ? `; missing: ${job.partial.missing.map((m) => m.label).join(", ")}` : ""}.`
          : (job.error ?? `The job would end ${job.status}.`);
    return {
      ok: true,
      issues: check.issues,
      plan: summarisePlan(check.plan),
      steps,
      messages: job.messages.map((m) => ({
        from: m.from,
        to: m.to,
        fromNode: m.fromNode,
        writtenWave: m.writtenWave,
        deliveredTo: (m as { deliveredToNode?: string | null }).deliveredToNode ?? (m.deliveredToRun ? (job.nodeRuns.find((r) => r.id === m.deliveredToRun)?.nodeId ?? null) : null),
        route: m.route,
      })),
      outcome: job.status,
      outcomeNote: [outcomeNote, notes.ask, notes.paused].filter(Boolean).join(" "),
      tokens,
      elapsedMs: Date.now() - t0,
    };
  } finally {
    try {
      store?.close();
    } catch {
      /* already closed */
    }
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}
