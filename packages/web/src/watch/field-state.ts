/**
 * The watch view (design §5.3, §5.6) as a pure function of the job: one goal
 * field, one row per farmer, each row growing from seeds to ripe as that
 * farmer's work goes from waiting to working to done. Kept free of React so
 * it can be unit-tested; the field and the feed only draw what this returns,
 * so animation can never hold a result back.
 */
import { formatTokens, layoutToPlan, workingCrew, type FarmhandView, type JobDetail, type Layout, type LayoutNode, type NodeRunView } from "@tilth/shared";

export type RowStage = "seeds" | "sprouts" | "growing" | "ripe" | "wilted";
export type FieldState = "idle" | "walking" | "working" | "paused" | "harvest" | "failed";

/** One piece of a farmer's part: one run they owe the job. */
interface Unit {
  node: string;
  /** Run node id (Talk it over seats are `<node>.r<round>.<seat>`). */
  runId: string;
  agent: string;
  kind: "work" | "check" | "talk" | "together";
  label: string;
}

export interface FieldRow {
  agent: string;
  name: string;
  role: string;
  isLead: boolean;
  stage: RowStage;
  /** 0–1: done units plus half of the running ones, over all units. */
  growth: number;
  done: number;
  units: number;
  working: boolean;
  /** Plain status under the name: "done: the brief", "drafting, 2nd try". */
  status: string;
  /** Names of the farmers whose finished work is waiting on this row. */
  crateFrom: string[];
  /** The farmer whose row this farmer is checking right now. */
  checking: string | null;
  /** The try this farmer is on (1 for the first pass). */
  attempt: number;
}

export interface FieldView {
  goal: string;
  rows: FieldRow[];
  /** 0–1 over all rows. */
  progress: number;
  state: FieldState;
  lead: string;
  /** Short line for the field's sign. */
  sign: string;
}

export const cap = (s: string) => (s ? s.charAt(0).toUpperCase() + s.slice(1) : s);
const ordinalTry = (n: number) => (n === 2 ? "2nd" : n === 3 ? "3rd" : `${n}th`);

export type Names = (agent: string) => { name: string; role: string };

export function namesFrom(hands: FarmhandView[]): Names {
  const by = new Map(hands.map((h) => [h.id, h]));
  return (agent) => {
    const h = by.get(agent);
    return { name: h?.name ?? cap(agent), role: agent === "foreman" ? "lead" : (h?.role ?? "farmer") };
  };
}

const currentRevision = (job: JobDetail) => Math.max(0, ...job.nodeRuns.map((r) => r.revision));

/** Runs of the current revision for a node, or the revision-0 runs if it has not rerun. */
function runsFor(job: JobDetail, runId: string): NodeRunView[] {
  const all = job.nodeRuns.filter((r) => r.nodeId === runId);
  const rev = currentRevision(job);
  const mine = all.filter((r) => r.revision === rev);
  return mine.length ? mine : all;
}

const agentOf = (n: LayoutNode | undefined): string | null =>
  !n ? null : n.type === "plot" || n.type === "inspector_hut" ? (n.config.agent ?? null) : n.type === "barn" ? n.config.agent : null;

/** What each farmer owes the job, from the layout (works for any layout, plan-shaped or not). */
function unitsOf(layout: Layout): Unit[] {
  const units: Unit[] = [];
  const byId = new Map(layout.nodes.map((n) => [n.id, n]));
  const stepNo = new Map<string, number>();
  const plan = layoutToPlan(layout);
  if (plan.ok)
    plan.plan.steps.forEach((s, i) => {
      if (s.kind === "work") {
        s.farmers.forEach((f) => stepNo.set(f.id, i + 1));
        s.check?.by.forEach((c) => stepNo.set(c.id, i + 1));
      } else stepNo.set(s.id, i + 1);
    });
  const labelOf = (n: LayoutNode) => n.label ?? (stepNo.has(n.id) ? `step ${stepNo.get(n.id)}` : "their part");
  for (const n of layout.nodes) {
    if (n.type === "plot" && n.config.agent) units.push({ node: n.id, runId: n.id, agent: n.config.agent, kind: "work", label: labelOf(n) });
    if (n.type === "inspector_hut" && n.config.agent) units.push({ node: n.id, runId: n.id, agent: n.config.agent, kind: "check", label: n.config.angle ?? "the check" });
    if (n.type === "barn") units.push({ node: n.id, runId: n.id, agent: n.config.agent, kind: "together", label: "putting it together" });
    if (n.type === "long_table") {
      const seats = layout.edges.filter((e) => e.kind === "path" && e.to === `${n.id}.in`).map((e) => agentOf(byId.get(e.from.split(".")[0]!)));
      for (let r = 1; r <= n.config.rounds; r++) seats.forEach((a, k) => a && units.push({ node: n.id, runId: `${n.id}.r${r}.${k + 1}`, agent: a, kind: "talk", label: "talking it over" }));
    }
  }
  return units;
}

/** For nodes inside a check's send-back loop: how many times the work was sent back, so older passes no longer count. */
function requiredPass(job: JobDetail, node: string): number {
  let need = 0;
  for (const l of job.plan?.loops ?? []) {
    if (!l.body.includes(node)) continue;
    need = Math.max(need, runsFor(job, l.gauge).filter((r) => r.meta.outcome === "retry").length);
  }
  return need;
}

type UnitState = "waiting" | "running" | "done" | "failed";

function unitState(job: JobDetail, u: Unit): { state: UnitState; attempt: number; error: string | null } {
  const runs = runsFor(job, u.runId);
  const need = requiredPass(job, u.node);
  const attempt = need + 1;
  if (runs.some((r) => r.status === "running")) return { state: "running", attempt, error: null };
  if (runs.some((r) => (r.status === "succeeded" || r.status === "skipped") && r.iteration >= need)) return { state: "done", attempt, error: null };
  const last = runs[runs.length - 1];
  if (last && (last.status === "failed" || (last.status === "cancelled" && job.status !== "paused")) && last.iteration >= need) return { state: "failed", attempt, error: last.error };
  return { state: "waiting", attempt, error: null };
}

/** The farmers whose work feeds a node, by name. */
function producers(layout: Layout, node: string): string[] {
  const byId = new Map(layout.nodes.map((n) => [n.id, n]));
  const out: string[] = [];
  for (const e of layout.edges) {
    if (e.kind !== "path" || e.to !== `${node}.in`) continue;
    const src = byId.get(e.from.split(".")[0]!);
    if (!src) continue;
    if (src.type === "rain_gauge") {
      const target = layout.edges.find((x) => x.kind === "channel" && x.from === `${src.id}.retry`)?.to.split(".")[0];
      const a = agentOf(byId.get(target ?? ""));
      if (a) out.push(a);
    } else if (src.type === "long_table") {
      out.push(...layout.edges.filter((x) => x.kind === "path" && x.to === `${src.id}.in`).map((x) => agentOf(byId.get(x.from.split(".")[0]!))).filter((a): a is string => !!a));
    } else {
      const a = agentOf(src);
      if (a) out.push(a);
    }
  }
  return [...new Set(out)];
}

function fieldState(job: JobDetail | null): FieldState {
  if (!job) return "idle";
  switch (job.status) {
    case "planned":
      return "walking";
    case "running":
      return job.nodeRuns.some((r) => r.agent && r.status !== "pending") ? "working" : "walking";
    case "paused":
      return "paused";
    case "delivered":
    case "done_partial":
    case "done":
      return "harvest";
    default:
      return "failed";
  }
}

/** The field for a job (or, with no job, the plan about to start). */
export function fieldView(job: JobDetail | null, layout: Layout | null, names: Names, goal = ""): FieldView {
  const state = fieldState(job);
  if (!layout) return { goal: job?.task ?? goal, rows: [], progress: 0, state, lead: "foreman", sign: "" };
  const units = unitsOf(layout);
  const plan = layoutToPlan(layout);
  const barn = layout.nodes.find((n) => n.type === "barn");
  const lead = plan.ok ? plan.plan.lead : barn?.type === "barn" ? barn.config.agent : "foreman";
  const order = plan.ok ? workingCrew(plan.plan) : [...new Set([...units.filter((u) => u.kind !== "together").map((u) => u.agent), lead])];
  const states = new Map(units.map((u) => [u, job ? unitState(job, u) : { state: "waiting" as UnitState, attempt: 1, error: null }]));
  const byId = new Map(layout.nodes.map((n) => [n.id, n]));
  /** Has this part of the plan handed its work on? A check only when it was happy (or gave up). */
  const nodeDone = (id: string): boolean => {
    const n = byId.get(id);
    if (!job || !n) return false;
    if (n.type === "seed_shed") return true;
    if (n.type === "rain_gauge") {
      const last = runsFor(job, id).filter((r) => r.status === "succeeded").pop();
      return !!last && (last.meta.outcome === "pass" || last.meta.outcome === "exhausted");
    }
    const mine = units.filter((u) => u.node === id);
    return mine.length > 0 && mine.every((u) => states.get(u)!.state === "done");
  };

  const rows: FieldRow[] = order.map((agent) => {
    const mine = units.filter((u) => u.agent === agent);
    const st = mine.map((u) => ({ u, ...states.get(u)! }));
    const done = st.filter((s) => s.state === "done").length;
    const running = st.filter((s) => s.state === "running");
    const failed = st.find((s) => s.state === "failed");
    const total = Math.max(1, mine.length);
    const growth = (done + 0.5 * running.length) / total;
    const stage: RowStage = failed ? "wilted" : growth >= 1 ? "ripe" : growth >= 0.5 ? "growing" : growth > 0 ? "sprouts" : "seeds";
    const { name, role } = names(agent);
    const isLead = agent === lead;
    const current = running[0];
    const attempt = Math.max(1, ...st.filter((s) => s.u.kind === "work").map((s) => s.attempt));
    const nameOf = (a: string) => names(a).name;
    let checking: string | null = null;
    if (current?.u.kind === "check") checking = producers(layout, current.u.node)[0] ?? null;
    let status: string;
    if (failed) status = `couldn't finish: ${(failed.error ?? "the run failed").split("\n")[0]!.slice(0, 80)}`;
    else if (current) {
      const tryText = current.attempt > 1 ? `, ${ordinalTry(current.attempt)} try` : "";
      status =
        current.u.kind === "check"
          ? `checking ${checking ? `${nameOf(checking)}'s` : "the"} row`
          : current.u.kind === "talk"
            ? "talking it over"
            : current.u.kind === "together"
              ? "putting it all together"
              : `working on ${current.u.label.toLowerCase()}${tryText}`;
    } else if (stage === "ripe") status = isLead ? "put it all together" : `done: ${[...new Set(mine.filter((u) => u.kind === "work").map((u) => u.label.toLowerCase()))].join(", ") || "checked"}`;
    else if (attempt > 1 && st.some((s) => s.u.kind === "work" && s.state !== "done")) status = `sent back, ${ordinalTry(attempt)} try next`;
    else if (done > 0) status = "partly done";
    else status = isLead ? "combines it all at the end" : "waiting";
    // A crate: finished work from teammates waiting at this row.
    const next = st.find((s) => s.state === "waiting" || s.state === "running");
    const from = next && byId.get(next.u.node) ? producers(layout, next.u.node).filter((a) => a !== agent) : [];
    const sources = next ? layout.edges.filter((e) => e.kind === "path" && e.to === `${next.u.node}.in`).map((e) => e.from.split(".")[0]!) : [];
    const crateFrom = job && next && from.length && sources.every(nodeDone) ? from.map(nameOf) : [];
    return { agent, name, role, isLead, stage, growth, done, units: mine.length, working: running.length > 0, status, crateFrom, checking, attempt };
  });

  const progress = state === "harvest" ? 1 : rows.length ? rows.reduce((a, r) => a + r.growth, 0) / rows.length : 0;
  const sign =
    state === "harvest"
      ? "Ready to harvest"
      : state === "failed"
        ? job?.status === "cancelled"
          ? "Stopped"
          : "Something went wrong"
        : state === "idle"
          ? "Not started"
          : state === "walking"
            ? "The crew is heading out"
            : state === "paused"
              ? `Paused, ${Math.round(progress * 100)}% grown`
              : `${Math.round(progress * 100)}% grown`;
  return { goal: job?.task ?? goal, rows, progress, state, lead, sign };
}

// ---- What the crew is saying ----

export interface FeedEntry {
  key: string;
  from: string;
  to?: string;
  tag?: string;
  text: string;
  tone?: "check" | "sent-back" | "done" | "bad" | "note";
}

/** The crew's story in sentences (§5.3): hand-offs, notes, checks and the lead's final word. */
export function crewFeed(job: JobDetail | null, names: Names): FeedEntry[] {
  if (!job?.layout) return [];
  const layout = job.layout;
  const byId = new Map(layout.nodes.map((n) => [n.id, n]));
  const nameOf = (a: string | null) => (a ? names(a).name : "Someone");
  const plan = layoutToPlan(layout);
  const lead = plan.ok ? plan.plan.lead : "foreman";
  const out: (FeedEntry & { at: string })[] = [];
  const first = job.nodeRuns.find((r) => r.startedAt);
  out.push({ key: "start", at: job.createdAt, from: nameOf(lead), text: job.status === "planned" ? "The crew is heading out." : "The crew is heading out to the field." });
  const words = (runId: string) => job.artifacts.filter((a) => a.nodeRunId === runId).reduce((m, a) => Math.max(m, a.words), 0);
  const successors = (node: string) =>
    [...new Set(layout.edges.filter((e) => e.kind === "path" && e.from.split(".")[0] === node).map((e) => e.to.split(".")[0]!))].map((id) => byId.get(id)).filter((n): n is LayoutNode => !!n);
  /** Who a node's work goes to next, skipping the check decision. */
  const nextAgents = (node: string): string[] => {
    const res: string[] = [];
    for (const s of successors(node)) {
      if (s.type === "rain_gauge") res.push(...successors(s.id).flatMap((x) => (agentOf(x) ? [agentOf(x)!] : [])));
      else if (s.type === "long_table") res.push("everyone");
      else if (agentOf(s)) res.push(agentOf(s)!);
    }
    return [...new Set(res)];
  };

  for (const r of job.nodeRuns) {
    const n = byId.get(r.nodeId) ?? byId.get(r.nodeId.split(".")[0]!);
    if (!n) continue;
    const at = r.finishedAt ?? r.startedAt ?? first?.startedAt ?? job.createdAt;
    if (r.status === "failed" && r.agent) out.push({ key: r.id, at, from: nameOf(r.agent), text: `Couldn't finish: ${(r.error ?? "the run failed").split("\n")[0]!.slice(0, 120)}`, tone: "bad" });
    if (r.status !== "succeeded") continue;
    if (n.type === "plot" && r.agent) {
      const to = nextAgents(n.id).filter((a) => a !== r.agent);
      const what = n.label ?? "My part";
      const w = words(r.id);
      const tries = r.iteration > 0 ? ` (try ${r.iteration + 1})` : "";
      out.push({ key: r.id, at, from: nameOf(r.agent), ...(to.length ? { to: to.map((a) => (a === "everyone" ? "everyone" : nameOf(a))).join(", ") } : {}), text: `${what} is ready${tries}${w ? `: ${w} words` : ""}.` });
    } else if (n.type === "inspector_hut" && r.agent) {
      const review = (r.meta.review ?? {}) as { score?: number | null; verdict?: string; blocking?: number; issues?: string[] };
      const target = layout.edges.find((e) => e.kind === "path" && e.to === `${n.id}.in`)?.from.split(".")[0];
      const gauge = layout.edges.find((e) => e.from === `${n.id}.out`)?.to.split(".")[0];
      const sentBack = job.nodeRuns.some((g) => g.nodeId === gauge && g.iteration === r.iteration && g.revision === r.revision && g.meta.outcome === "retry");
      const good = review.verdict === "pass" && !review.blocking;
      const reason = review.issues?.[0];
      const score = typeof review.score === "number" ? ` (${review.score} of 5)` : "";
      out.push({
        key: r.id,
        at,
        from: nameOf(r.agent),
        to: nameOf(agentOf(byId.get(target ?? ""))),
        tag: `check ${r.iteration + 1}`,
        text: good ? `Looks good${score}.` : `Not yet${score}${reason ? `: ${reason.replace(/[.\s]+$/, "")}` : ""}.${sentBack ? " Sending it back." : ""}`,
        tone: good ? "check" : "sent-back",
      });
    } else if (n.type === "rain_gauge" && r.meta.outcome === "exhausted") {
      out.push({ key: r.id, at, from: nameOf(lead), text: "The check still wasn't happy after the last try; I'll pass it on with a note.", tone: "note" });
    } else if (n.type === "barn") {
      const w = job.deliverable?.words;
      out.push({
        key: r.id,
        at,
        from: nameOf(lead),
        to: "you",
        text: `Harvest is ready${w ? `: ${w} words` : ""}, used ${formatTokens(job.usage.buckets)} tokens.`,
        tone: "done",
      });
    }
  }
  for (const m of job.messages) {
    const run = job.nodeRuns.filter((r) => r.nodeId === m.fromNode && r.finishedAt).pop();
    out.push({ key: m.id, at: run?.finishedAt ?? job.createdAt, from: nameOf(m.from), to: nameOf(m.to), tag: "note", text: m.body, tone: "note" });
  }
  if (job.status === "failed") out.push({ key: "failed", at: job.finishedAt ?? "9999", from: nameOf(lead), text: job.error ?? "The job failed.", tone: "bad" });
  if (job.status === "running" && !job.deliverable) {
    const anyRunning = job.nodeRuns.some((r) => r.status === "running" && r.agent);
    if (anyRunning) out.push({ key: "wait", at: "9999", from: nameOf(lead), text: "I'll bring it in once every row is ripe." });
  }
  return out.sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0)).map(({ at: _a, ...e }) => e);
}

/** A plain name for any part of a running plan, for the details table. */
export function partName(layout: Layout | null, nodeId: string, names: Names): string {
  const n = layout?.nodes.find((x) => x.id === nodeId) ?? layout?.nodes.find((x) => nodeId.startsWith(`${x.id}.`));
  if (!n) return nodeId.includes(".repair") ? "Tidying a check's answer" : "Part of the plan";
  const seat = /\.r(\d+)\.(\d+)$/.exec(nodeId);
  switch (n.type) {
    case "seed_shed":
      return "Gathering your notes";
    case "plot":
      return n.label ?? "Doing the work";
    case "inspector_hut":
      return `${n.config.agent ? names(n.config.agent).name : "Someone"} checks${n.config.angle ? ` for ${n.config.angle}` : ""}`;
    case "rain_gauge":
      return "Good enough?";
    case "long_table":
      return seat ? `Talk it over, round ${seat[1]}` : "Talk it over";
    case "barn":
      return "Put it together";
    case "crossroads":
      return "Decide which way";
    case "market_stall":
      return "Ask me before sending";
  }
}

export function statusText(job: JobDetail): string {
  switch (job.status) {
    case "planned":
    case "running":
      return "working";
    case "paused":
      return "paused";
    case "delivered":
      return "ready";
    case "done_partial":
      return "ready (partial)";
    case "done":
      return "accepted";
    case "failed":
      return "failed";
    case "cancelled":
      return "cancelled";
  }
}
