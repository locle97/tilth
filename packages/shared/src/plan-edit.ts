/**
 * The plan editor's logic (design §5.2, M3b), shared by the browser and the
 * server: plain-sentence problems, "ready to start", and pure plan edits.
 * Nothing here mutates its input, so undo is keeping old plans.
 */
import { ENGINE_NODE_TYPES, type Issue } from "./layout.ts";
import { compile, type CompileContext, type ExecutionPlan } from "./compile.ts";
import { checkRule } from "./rules.ts";
import { TOKENS_PER_BUCKET } from "./buckets.ts";
import {
  PLAN_SCHEMA_ID,
  nodeSteps,
  parsePlan,
  planNodeIds,
  planToLayout,
  type Check,
  type Checker,
  type CrewPlan,
  type Farmer,
  type PlanStep,
  type StepKind,
  type TogetherStep,
  type WorkStep,
} from "./plan.ts";
import type { Layout } from "./layout.ts";

/** At most this many farmers side by side in one step (one wave runs 4 at once). */
export const MAX_STEP_FARMERS = 4;
export const MAX_CHECKERS = 3;
export const MAX_STEPS = 8;
export const DEFAULT_GOOD_ENOUGH = { ">=": [{ var: "review.score" }, 4] };

export const STEP_KIND_NAMES: Record<StepKind, string> = {
  work: "Do the work",
  talk_it_over: "Talk it over",
  put_together: "Put it together",
};

// ---- tokens ----

/** Buckets (internal unit) as tokens for people: 1 bucket = 10,000 standard-tier tokens. */
export function formatTokens(buckets: number): string {
  const t = buckets * TOKENS_PER_BUCKET;
  if (t < 1_000) return `${Math.round(t)}`;
  if (t < 1_000_000) return `${t < 10_000 ? (t / 1_000).toFixed(1).replace(/\.0$/, "") : Math.round(t / 1_000)}k`;
  return `${(t / 1_000_000).toFixed(t < 10_000_000 ? 2 : 1).replace(/\.?0+$/, "")}M`;
}
export const tokensToBuckets = (tokens: number) => tokens / TOKENS_PER_BUCKET;
export const bucketsToTokens = (buckets: number) => Math.round(buckets * TOKENS_PER_BUCKET);

// ---- problems ----

export interface PlanProblem {
  level: "error" | "warning";
  message: string;
  /** Step index the problem belongs on; -1 is the goal; absent means the whole plan. */
  step?: number;
}

const ordinal = (i: number) => `Step ${i + 1}`;

/** The plan's own rules (§5.2), in plain sentences. */
export function planProblems(p: CrewPlan, ctx: { roster?: { id: string }[] } = {}): PlanProblem[] {
  const out: PlanProblem[] = [];
  const err = (message: string, step?: number) => out.push({ level: "error", message, ...(step !== undefined ? { step } : {}) });
  const warn = (message: string, step?: number) => out.push({ level: "warning", message, ...(step !== undefined ? { step } : {}) });
  const roster = ctx.roster ? new Set(ctx.roster.map((r) => r.id)) : null;
  const known = (a: string) => !roster || roster.has(a);
  const who = (a: string | undefined) => (a ? a.charAt(0).toUpperCase() + a.slice(1) : "Someone");

  if (!p.name.trim()) err("Give the plan a name.");
  if (p.goal.brain_notes.length > 8) err(`The goal includes ${p.goal.brain_notes.length} notes; the most is 8.`, -1);
  if (p.goal.brain_search.top_k < 0 || p.goal.brain_search.top_k > 8) err("Search for between 0 and 8 matching notes.", -1);
  if (!p.crew.includes(p.lead)) err(`The lead, ${who(p.lead)}, is not in the crew.`);
  if (!known(p.lead)) err(`There is no farmer called "${p.lead}" to lead.`);
  for (const a of p.crew) if (!known(a)) err(`There is no farmer called "${a}" on your farm.`);

  const work = p.steps.filter((s) => s.kind !== "put_together");
  if (!work.length) err("Add a step: who does what.");
  if (work.length > MAX_STEPS) err(`A plan has at most ${MAX_STEPS} steps before putting it together.`);
  const last = p.steps[p.steps.length - 1];
  if (!last || last.kind !== "put_together") err("The last step must be Put it together.");
  if (work.length && p.steps[0] && p.steps[0].kind !== "work") err("The first step must be Do the work.", 0);

  p.steps.forEach((s, i) => {
    const n = ordinal(i);
    if (s.kind === "put_together" && i !== p.steps.length - 1) err(`${n}: Put it together can only be the last step.`, i);
    if (s.kind === "work") {
      if (!s.farmers.length) err(`${n} has no farmer.`, i);
      if (s.farmers.length > MAX_STEP_FARMERS) err(`${n} has ${s.farmers.length} farmers; at most ${MAX_STEP_FARMERS} work side by side.`, i);
      const seen = new Set<string>();
      for (const f of s.farmers) {
        if (!f.agent) err(`${n}: pick who does this.`, i);
        else {
          if (!p.crew.includes(f.agent)) err(`${n}: ${who(f.agent)} is not in the crew.`, i);
          if (!known(f.agent)) err(`${n}: there is no farmer called "${f.agent}".`, i);
          if (seen.has(f.agent)) warn(`${n}: ${who(f.agent)} is in this step twice.`, i);
          seen.add(f.agent);
        }
        if (!f.piece.trim()) err(`${n}: say what ${who(f.agent)} should do.`, i);
        if (f.piece.length > 2_000) err(`${n}: what ${who(f.agent)} should do is over 2,000 characters.`, i);
        if (f.timeout_s < 1 || f.timeout_s > 900) err(`${n}: the time limit must be 1 to 900 seconds.`, i);
      }
      const c = s.check;
      if (c) {
        if (s.farmers.length > 1) err(`${n}: a check goes on a step with one farmer. Put the farmer you want checked in their own step.`, i);
        if (!c.by.length) err(`${n}: pick who checks it.`, i);
        if (c.by.length > MAX_CHECKERS) err(`${n}: at most ${MAX_CHECKERS} farmers check one step.`, i);
        for (const h of c.by) {
          if (!h.agent) err(`${n}: pick who checks it.`, i);
          else {
            if (!p.crew.includes(h.agent)) err(`${n}: ${who(h.agent)} checks it but is not in the crew.`, i);
            if (!known(h.agent)) err(`${n}: there is no farmer called "${h.agent}".`, i);
          }
          if (!h.angle?.trim()) err(`${n}: say what ${who(h.agent)} checks for.`, i);
          if (h.rubric.length > 6) err(`${n}: a check has at most 6 points to look for.`, i);
        }
        if (!Number.isInteger(c.send_back_max) || c.send_back_max < 1 || c.send_back_max > 3)
          err(`${n}: this check can send work back ${c.send_back_max} times; it must be 1 to 3, or it could go on forever.`, i);
        if (c.good_enough === undefined) err(`${n}: say what "good enough" means for this check.`, i);
        else if (checkRule(c.good_enough).length) err(`${n}: the "good enough" rule for this check is not valid.`, i);
      }
    }
    if (s.kind === "talk_it_over") {
      const prev = p.steps[i - 1];
      if (!prev || prev.kind !== "work") err(`${n}: Talk it over comes right after a step where farmers work side by side.`, i);
      else if (prev.farmers.length < 2) err(`${n}: Talk it over needs 2 to 4 farmers in the step before it.`, i);
      else if (prev.check) err(`${n}: Talk it over cannot follow a checked step. Move the check to a later step.`, i);
      if (s.rounds < 1 || s.rounds > 2) err(`${n}: talk it over once or twice.`, i);
    }
    if (s.kind === "put_together") {
      const prev = p.steps[i - 1];
      const inputs = !prev ? 0 : prev.kind === "work" ? (prev.check ? 1 : prev.farmers.length) : prev.kind === "talk_it_over" ? (p.steps[i - 2]?.kind === "work" ? (p.steps[i - 2] as WorkStep).farmers.length : 0) : 1;
      if (s.min_inputs < 1) err(`${n}: the lead needs at least one piece to put together.`, i);
      else if (inputs > 0 && s.min_inputs > inputs) err(`${n}: the lead waits for ${s.min_inputs} pieces, but only ${inputs} arrive.`, i);
      if (s.piece && s.piece.length > 2_000) err(`${n}: the lead's instructions are over 2,000 characters.`, i);
    }
  });
  return out;
}

/**
 * The engine's own checks (validator, §7.4), put on the step they concern in
 * plain words. The plan rules above catch nearly everything first; this is
 * the safety net, so the editor never offers Start on a plan the server
 * refuses.
 */
export function plainIssue(issue: Issue, p: CrewPlan): PlanProblem {
  const steps = nodeSteps(p);
  const step = issue.node !== undefined ? steps.get(issue.node) : undefined;
  const where = step === undefined ? "" : step < 0 ? "The goal: " : `${ordinal(step)}: `;
  const tool = /the tool "([^"]+)"/.exec(issue.message)?.[1];
  let message: string;
  switch (issue.rule) {
    case "V10":
      message = `${where}the tool "${tool ?? "?"}" can change things outside Tilth. Only tools that just read are allowed here.`;
      break;
    case "V13": {
      const m = /makes (\d+) agent runs; its limit is (\d+)/.exec(issue.message);
      message = m ? `In the worst case the crew works ${m[1]} times; this plan allows ${m[2]}. Raise the limit or allow fewer send-backs.` : `${where}this plan is bigger than Tilth allows.`;
      break;
    }
    case "V14": {
      const m = /estimate is ([\d.]+) buckets; the farm's limit is ([\d.]+)/.exec(issue.message);
      message = m ? `In the worst case this plan uses about ${formatTokens(Number(m[1]))} tokens, more than its spending limit of ${formatTokens(Number(m[2]))}.` : "This plan could go over its spending limit.";
      break;
    }
    case "V17":
      message = `${where}more than 4 farmers would work at once; the rest wait their turn.`;
      break;
    case "V04":
    case "V06":
      message = `${where}this check cannot send the work back to that step.`;
      break;
    case "V16":
      message = `${where}this work never reaches the lead.`;
      break;
    default:
      message = `${where}${plainWords(issue.message)}`;
  }
  return { level: issue.level, message, ...(step !== undefined ? { step } : {}) };
}

/** Last-resort rewording of an engine message, so building names never reach the screen. */
export function plainWords(s: string): string {
  return s
    .replace(/Inspector's Huts?/g, "check")
    .replace(/Rain Gauges?/g, "check")
    .replace(/Seed Sheds?/g, "goal")
    .replace(/Long Tables?/g, "talk-it-over step")
    .replace(/Market Stalls?/g, "ask-me-first step")
    .replace(/Crossroads/g, "decide step")
    .replace(/\bBarns?\b/g, "put-together step")
    .replace(/\bPlots?\b/g, "step")
    .replace(/\bbuildings?\b/g, "steps")
    .replace(/\bfarmhands?\b/g, "farmer")
    .replace(/\bfarm\b/g, "plan")
    .replace(/([\d.]+) buckets/g, (_, b: string) => `${formatTokens(Number(b))} tokens`);
}

export interface PlanCheck {
  /** True exactly when Start is allowed. */
  ok: boolean;
  layout: Layout | null;
  plan: ExecutionPlan | null;
  problems: PlanProblem[];
  /** The engine issues behind the problems, for tests and logs. */
  issues: Issue[];
}

/**
 * "Ready to start" (§5.2): the plan rules, then the full validator on the
 * layout it compiles to, plus "can the engine run every part yet". The browser
 * runs it for live feedback and the server runs it again when Start is
 * pressed; the property test holds them to the same answer.
 */
export function checkPlan(raw: unknown, ctx: CompileContext = {}): PlanCheck {
  const parsed = parsePlan(raw);
  if (!parsed.ok) return { ok: false, layout: null, plan: null, problems: [{ level: "error", message: parsed.message }], issues: [] };
  const p = parsed.plan;
  const problems = planProblems(p, ctx);
  let layout: Layout;
  try {
    layout = planToLayout(p);
  } catch (e) {
    return { ok: false, layout: null, plan: null, problems: [...problems, { level: "error", message: (e as Error).message }], issues: [] };
  }
  const r = compile(layout, ctx);
  const issues: Issue[] = [...r.issues];
  for (const n of r.layout?.nodes ?? []) if (!ENGINE_NODE_TYPES.includes(n.type)) issues.push({ rule: "M4", level: "error", message: "This kind of step arrives in M4.", node: n.id });
  // Plan-rule problems already say it in plain words; add engine issues only where they say something new.
  const seen = new Set(problems.map((x) => `${x.step ?? ""}|${x.message}`));
  for (const i of issues) {
    const pi = plainIssue(i, p);
    const k = `${pi.step ?? ""}|${pi.message}`;
    if (!seen.has(k) && !(problems.some((x) => x.level === "error" && x.step === pi.step) && i.rule === "V11")) {
      problems.push(pi);
      seen.add(k);
    }
  }
  const ok = r.ok && !issues.some((i) => i.level === "error") && !problems.some((x) => x.level === "error");
  return { ok, layout: r.layout ?? layout, plan: r.plan, problems, issues };
}

// ---- edits ----

const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;
const slug = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 40) || "step";

/** A node id not yet used in the plan: `base`, `base_2`, ... */
export function freshId(p: CrewPlan, base: string): string {
  const taken = new Set(planNodeIds(p));
  const b = /^[a-z]/.test(slug(base)) ? slug(base) : `s_${slug(base)}`;
  if (!taken.has(b)) return b;
  for (let i = 2; ; i++) if (!taken.has(`${b}_${i}`)) return `${b}_${i}`;
}

/** An empty plan: the lead and the last step, ready for a goal and the work. */
export function emptyPlan(id = "my_plan", name = "My plan"): CrewPlan {
  const r = parsePlan({
    schema: PLAN_SCHEMA_ID,
    id,
    name,
    goal: { brain_search: { query: "{{task}}", top_k: 5 } },
    crew: ["foreman"],
    lead: "foreman",
    steps: [{ kind: "put_together", id: "together", mode: "merge", min_inputs: 1 }],
  });
  if (!r.ok) throw new Error(r.message);
  return r.plan;
}

/** Index where new steps go: just before Put it together. */
const insertAt = (p: CrewPlan) => (p.steps[p.steps.length - 1]?.kind === "put_together" ? p.steps.length - 1 : p.steps.length);

export function setPlanFields(p: CrewPlan, patch: Partial<Pick<CrewPlan, "name" | "description" | "limits">>): CrewPlan {
  return { ...clone(p), ...clone(patch) };
}

export function setGoal(p: CrewPlan, patch: Partial<CrewPlan["goal"]>): CrewPlan {
  const next = clone(p);
  next.goal = { ...next.goal, ...clone(patch) };
  return next;
}

export function addToCrew(p: CrewPlan, agent: string): CrewPlan {
  if (p.crew.includes(agent)) return p;
  const next = clone(p);
  next.crew.push(agent);
  return next;
}

/** Takes a farmer off the crew and off every step they were on. The lead stays. */
export function removeFromCrew(p: CrewPlan, agent: string): CrewPlan {
  if (agent === p.lead) return p;
  const next = clone(p);
  next.crew = next.crew.filter((a) => a !== agent);
  for (const s of next.steps) {
    if (s.kind !== "work") continue;
    s.farmers = s.farmers.filter((f) => f.agent !== agent);
    if (s.check) s.check.by = s.check.by.filter((h) => h.agent !== agent);
  }
  return next;
}

export function setLead(p: CrewPlan, agent: string): CrewPlan {
  const next = clone(addToCrew(p, agent));
  next.lead = agent;
  return next;
}

export function newFarmer(p: CrewPlan, agent: string | undefined, piece = "{{task}}"): Farmer {
  return { id: freshId(p, agent ?? "farmer"), agent, piece, model: "standard", board: "inputs", timeout_s: 300, on_fail: "halt" };
}

function newChecker(p: CrewPlan, agent: string | undefined, angle = ""): Checker {
  return { id: freshId(p, `${agent ?? "someone"}_checks`), agent, angle, rubric: [], model: "standard", timeout_s: 300 };
}

/** Adds a step before Put it together (or at `at`). A work step can start with one farmer. */
export function addStep(p: CrewPlan, kind: Exclude<StepKind, "put_together">, opts: { agent?: string; piece?: string; label?: string; at?: number } = {}): CrewPlan {
  let next = clone(p);
  if (opts.agent) next = addToCrew(next, opts.agent);
  let step: PlanStep;
  if (kind === "work") {
    // A new step starts with one farmer slot, so picking who does it is a plain choice.
    const farmers = [newFarmer(next, opts.agent, opts.piece ?? "{{task}}")];
    if (farmers[0] && opts.label) farmers[0].label = opts.label;
    step = { kind: "work", farmers };
  } else {
    step = { kind: "talk_it_over", id: freshId(next, "talk"), rounds: 1, model: "standard", timeout_s: 300 };
  }
  const at = Math.max(0, Math.min(opts.at ?? insertAt(next), insertAt(next)));
  next.steps.splice(at, 0, step);
  return fitTurns(next);
}

/** Removes a step. Put it together is always the last step and stays. */
export function removeStep(p: CrewPlan, i: number): CrewPlan {
  const s = p.steps[i];
  if (!s || s.kind === "put_together") return p;
  const next = clone(p);
  next.steps.splice(i, 1);
  return next;
}

/** Moves a step up (-1) or down (+1). Put it together never moves. */
export function moveStep(p: CrewPlan, i: number, dir: -1 | 1): CrewPlan {
  const j = i + dir;
  const a = p.steps[i];
  const b = p.steps[j];
  if (!a || !b || a.kind === "put_together" || b.kind === "put_together") return p;
  const next = clone(p);
  next.steps[i] = clone(b);
  next.steps[j] = clone(a);
  return next;
}

/** Patches a Talk it over or Put it together step. */
export function updateStep(p: CrewPlan, i: number, patch: Record<string, unknown>): CrewPlan {
  const s = p.steps[i];
  if (!s || s.kind === "work") return p;
  const next = clone(p);
  const merged = { ...next.steps[i]!, ...clone(patch) } as PlanStep;
  for (const [k, v] of Object.entries(merged)) if (v === undefined) delete (merged as Record<string, unknown>)[k];
  next.steps[i] = merged;
  return next;
}

export function addFarmer(p: CrewPlan, i: number, agent?: string, piece = "{{task}}"): CrewPlan {
  const s = p.steps[i];
  if (!s || s.kind !== "work") return p;
  const next = agent ? addToCrew(clone(p), agent) : clone(p);
  (next.steps[i] as WorkStep).farmers.push(newFarmer(next, agent, piece));
  return fitTurns(next);
}

export function removeFarmer(p: CrewPlan, i: number, fi: number): CrewPlan {
  const s = p.steps[i];
  if (!s || s.kind !== "work" || !s.farmers[fi]) return p;
  const next = clone(p);
  (next.steps[i] as WorkStep).farmers.splice(fi, 1);
  return next;
}

export function updateFarmer(p: CrewPlan, i: number, fi: number, patch: Partial<Omit<Farmer, "id">>): CrewPlan {
  const s = p.steps[i];
  if (!s || s.kind !== "work" || !s.farmers[fi]) return p;
  let next = clone(p);
  if (patch.agent) next = addToCrew(next, patch.agent);
  const f = { ...(next.steps[i] as WorkStep).farmers[fi]!, ...clone(patch) };
  for (const [k, v] of Object.entries(f)) if (v === undefined) delete (f as Record<string, unknown>)[k];
  (next.steps[i] as WorkStep).farmers[fi] = f;
  return next;
}

/**
 * Worst-case farmer turns of a plan, counted from its steps (§7.5 step 6).
 * Edits that add work raise the plan's turn limit to fit, so adding a check
 * never silently makes a plan unstartable; they never lower it.
 */
export function worstTurns(p: CrewPlan): number {
  let n = 0;
  p.steps.forEach((s, i) => {
    if (s.kind === "work") {
      const loops = s.check ? 1 + Math.max(0, s.check.send_back_max) : 1;
      n += (s.farmers.length + (s.check?.by.length ?? 0)) * loops;
    } else if (s.kind === "talk_it_over") {
      const prev = p.steps[i - 1];
      n += s.rounds * (prev?.kind === "work" ? prev.farmers.length : 0);
    } else n += 1;
  });
  return n;
}

function fitTurns(p: CrewPlan): CrewPlan {
  const need = Math.min(30, worstTurns(p));
  if (need <= p.limits.max_runs) return p;
  return { ...p, limits: { ...p.limits, max_runs: need } };
}

/**
 * Raises the plan's own spending ceiling when an edit makes its worst case
 * cost more (never lowers it, at most 1M tokens), so growing a plan does not
 * make it unstartable by surprise. The job's spending limit is separate.
 */
export function fitSpending(p: CrewPlan, ctx: CompileContext = {}): CrewPlan {
  let layout: Layout;
  try {
    layout = planToLayout(p);
  } catch {
    return p;
  }
  const high = compile(layout, ctx).plan?.estimate.high;
  if (high === undefined || high <= p.limits.max_buckets || p.limits.max_buckets >= 100) return p;
  return { ...p, limits: { ...p.limits, max_buckets: Math.min(100, Math.ceil(high * 1.1)) } };
}

/** Puts a check on a work step: `agent` reviews it, sends it back up to 2 times by default. */
export function addCheck(p: CrewPlan, i: number, agent?: string, angle = "quality and accuracy"): CrewPlan {
  const s = p.steps[i];
  if (!s || s.kind !== "work" || s.check) return p;
  const next = agent ? addToCrew(clone(p), agent) : clone(p);
  const check: Check = { id: freshId(next, "check"), by: [], good_enough: clone(DEFAULT_GOOD_ENOUGH), send_back_max: 2, if_never: "pass_with_flag" };
  (next.steps[i] as WorkStep).check = check;
  check.by.push(newChecker(next, agent, angle));
  return fitTurns(next);
}

export function removeCheck(p: CrewPlan, i: number): CrewPlan {
  const s = p.steps[i];
  if (!s || s.kind !== "work" || !s.check) return p;
  const next = clone(p);
  delete (next.steps[i] as WorkStep).check;
  return next;
}

export function updateCheck(p: CrewPlan, i: number, patch: Partial<Pick<Check, "good_enough" | "send_back_max" | "if_never" | "label">>): CrewPlan {
  const s = p.steps[i];
  if (!s || s.kind !== "work" || !s.check) return p;
  const next = clone(p);
  const ws = next.steps[i] as WorkStep;
  ws.check = { ...ws.check!, ...clone(patch) };
  return fitTurns(next);
}

export function addChecker(p: CrewPlan, i: number, agent?: string, angle = ""): CrewPlan {
  const s = p.steps[i];
  if (!s || s.kind !== "work" || !s.check) return p;
  const next = agent ? addToCrew(clone(p), agent) : clone(p);
  (next.steps[i] as WorkStep).check!.by.push(newChecker(next, agent, angle));
  return fitTurns(next);
}

export function removeChecker(p: CrewPlan, i: number, ci: number): CrewPlan {
  const s = p.steps[i];
  if (!s || s.kind !== "work" || !s.check?.by[ci]) return p;
  const next = clone(p);
  (next.steps[i] as WorkStep).check!.by.splice(ci, 1);
  return next;
}

export function updateChecker(p: CrewPlan, i: number, ci: number, patch: Partial<Omit<Checker, "id">>): CrewPlan {
  const s = p.steps[i];
  if (!s || s.kind !== "work" || !s.check?.by[ci]) return p;
  let next = clone(p);
  if (patch.agent) next = addToCrew(next, patch.agent);
  const ws = next.steps[i] as WorkStep;
  ws.check!.by[ci] = { ...ws.check!.by[ci]!, ...clone(patch) };
  return next;
}

export function setTogether(p: CrewPlan, patch: Partial<Omit<TogetherStep, "kind" | "id">>): CrewPlan {
  const i = p.steps.findIndex((s) => s.kind === "put_together");
  return i < 0 ? p : updateStep(p, i, patch);
}

/** A copy of a plan to change: new id and name, so a starter stays as shipped. */
export function duplicatePlan(p: CrewPlan, taken: readonly string[] = []): CrewPlan {
  const next = clone(p);
  const base = `${p.id.replace(/^bp_/, "").replace(/_copy(_\d+)?$/, "")}_copy`.slice(0, 40);
  let id = `bp_${base}`;
  for (let i = 2; taken.includes(id); i++) id = `bp_${base}_${i}`;
  next.id = id;
  next.name = `${p.name.replace(/ \(copy\)$/, "")} (copy)`;
  if (next.meta) {
    const meta = { ...next.meta };
    delete meta.author;
    delete meta.saved_at;
    meta.tags = ((meta.tags as string[] | undefined) ?? []).filter((t) => t !== "starter");
    meta.copied_from = p.id;
    next.meta = meta;
  }
  return next;
}

// ---- undo / redo (100 steps, §5.2) ----

export const PLAN_HISTORY_LIMIT = 100;

export interface PlanHistory {
  past: CrewPlan[];
  present: CrewPlan;
  future: CrewPlan[];
}

export const planHistoryOf = (p: CrewPlan): PlanHistory => ({ past: [], present: p, future: [] });

/** Records an edit. A no-op never costs an undo step. */
export function commitPlan(h: PlanHistory, next: CrewPlan): PlanHistory {
  if (JSON.stringify(next) === JSON.stringify(h.present)) return h;
  return { past: [...h.past, h.present].slice(-PLAN_HISTORY_LIMIT), present: next, future: [] };
}

export function undoPlan(h: PlanHistory): PlanHistory {
  if (!h.past.length) return h;
  return { past: h.past.slice(0, -1), present: h.past[h.past.length - 1]!, future: [h.present, ...h.future].slice(0, PLAN_HISTORY_LIMIT) };
}

export function redoPlan(h: PlanHistory): PlanHistory {
  if (!h.future.length) return h;
  return { past: [...h.past, h.present].slice(-PLAN_HISTORY_LIMIT), present: h.future[0]!, future: h.future.slice(1) };
}

// ---- describing a plan ----

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
export const listNames = (xs: string[]) => (xs.length <= 1 ? xs.join("") : `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}`);

/** "hands the brief to Tansy": the line between two step cards. */
export function handOffLine(p: CrewPlan, i: number, name: (agent: string) => string = cap): string | null {
  const a = p.steps[i];
  const b = p.steps[i + 1];
  if (!a || !b) return null;
  const to = b.kind === "work" ? b.farmers.map((f) => (f.agent ? name(f.agent) : "?")) : b.kind === "put_together" ? [name(p.lead)] : [];
  const what = a.kind === "work" ? (a.check ? "the checked work" : a.farmers.length > 1 ? "all their work" : "the work") : a.kind === "talk_it_over" ? "the revised work" : "the result";
  if (b.kind === "talk_it_over") return `everyone reads everyone's work`;
  return to.length ? `hands ${what} to ${listNames(to)}` : `hands ${what} on`;
}

/** A delivery flag in plain words, for the person reading the harvest. */
export function plainFlag(flag: string): string {
  if (flag === "quality_gate_not_met") return "the check was never fully happy, so the lead marked what is still open";
  return flag.replace(/_/g, " ");
}
