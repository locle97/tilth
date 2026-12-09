/**
 * Plan document `tilth.plan/1` (design §7.0, M3b).
 *
 * People edit a plan: a goal, a crew and steps in order. The engine runs a
 * layout (`tilth.layout/1`). `planToLayout()` turns the first into the second;
 * `layoutToPlan()` goes back for layouts that have this shape. Both are pure,
 * so the browser and the server always agree on what a plan means.
 *
 * Node ids live in the plan (a farmer's id is the id of the work it becomes),
 * because the layout hash includes ids: that is what lets each starter plan
 * compile to exactly the layout hash of its M2 Blueprint.
 *
 * Plan-only facts that the layout has no place for (crew members who are not
 * on any step yet) ride along in `layout.meta.crew`, which the hash ignores.
 */
import { z } from "zod";
import {
  LAYOUT_SCHEMA_ID,
  barnConfigSchema,
  hutConfigSchema,
  layoutHash,
  parseLayout,
  plotConfigSchema,
  seedConfigSchema,
  splitRef,
  tableConfigSchema,
  type Layout,
  type LayoutEdge,
  type LayoutNode,
} from "./layout.ts";

export const PLAN_SCHEMA_ID = "tilth.plan/1";

const id = z.string();
const label = z.string().optional();

export const farmerSchema = plotConfigSchema.extend({ id, label });
export const checkerSchema = hutConfigSchema.extend({ id, label });

export const checkSchema = z.object({
  /** Becomes the check's pass-or-send-back node. */
  id,
  label,
  by: z.array(checkerSchema).default([]),
  /** Rule expression (rules.ts) over review.score, review.verdict, review.blocking. */
  good_enough: z.unknown().optional(),
  send_back_max: z.number().default(2),
  if_never: z.enum(["pass_with_flag", "halt", "ask_user"]).default("pass_with_flag"),
});

export const workStepSchema = z.object({
  kind: z.literal("work"),
  farmers: z.array(farmerSchema).default([]),
  check: checkSchema.optional(),
});

export const talkStepSchema = tableConfigSchema.extend({ kind: z.literal("talk_it_over"), id, label });

export const togetherStepSchema = barnConfigSchema.omit({ agent: true }).extend({ kind: z.literal("put_together"), id, label });

export const stepSchema = z.discriminatedUnion("kind", [workStepSchema, talkStepSchema, togetherStepSchema]);

export const goalSchema = seedConfigSchema.extend({ id: z.string().default("seed"), label });

export const planSchema = z.object({
  schema: z.literal(PLAN_SCHEMA_ID),
  id: z.string(),
  name: z.string().default(""),
  description: z.string().optional(),
  limits: z
    .object({
      max_runs: z.number().int().default(12),
      max_buckets: z.number().default(60),
      max_wall_minutes: z.number().default(30),
    })
    .default({ max_runs: 12, max_buckets: 60, max_wall_minutes: 30 }),
  meta: z.record(z.string(), z.unknown()).optional(),
  goal: goalSchema.default(goalSchema.parse({})),
  /** Farmer ids, in the order their chips show. */
  crew: z.array(z.string()).default([]),
  /** The farmer who puts it together. */
  lead: z.string().default("foreman"),
  steps: z.array(stepSchema).default([]),
});

export type CrewPlan = z.infer<typeof planSchema>;
export type PlanStep = z.infer<typeof stepSchema>;
export type WorkStep = z.infer<typeof workStepSchema>;
export type TalkStep = z.infer<typeof talkStepSchema>;
export type TogetherStep = z.infer<typeof togetherStepSchema>;
export type Farmer = z.infer<typeof farmerSchema>;
export type Checker = z.infer<typeof checkerSchema>;
export type Check = z.infer<typeof checkSchema>;
export type StepKind = PlanStep["kind"];

export type PlanParse = { ok: true; plan: CrewPlan } | { ok: false; message: string };

export function parsePlan(raw: unknown): PlanParse {
  const r = planSchema.safeParse(raw);
  if (r.success) return { ok: true, plan: r.data };
  const i = r.error.issues[0];
  return { ok: false, message: `This is not a valid plan (${PLAN_SCHEMA_ID}): ${i ? `${i.path.join(".") || "(root)"}: ${i.message}` : "unknown problem"}` };
}

// ---- plan → layout ----

const out = (node: string, port = "out") => `${node}.${port}`;

/** Drops keys whose value is undefined, so optional fields stay absent. */
function compact<T extends Record<string, unknown>>(o: T): T {
  return Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as T;
}

/** Every node id the plan uses, in plan order. */
export function planNodeIds(p: CrewPlan): string[] {
  const ids = [p.goal.id];
  for (const s of p.steps) {
    if (s.kind === "work") {
      ids.push(...s.farmers.map((f) => f.id));
      if (s.check) ids.push(...s.check.by.map((c) => c.id), s.check.id);
    } else ids.push(s.id);
  }
  return ids;
}

/** Which step (index) each node id belongs to; the goal is -1. */
export function nodeSteps(p: CrewPlan): Map<string, number> {
  const m = new Map<string, number>([[p.goal.id, -1]]);
  p.steps.forEach((s, i) => {
    if (s.kind === "work") {
      for (const f of s.farmers) m.set(f.id, i);
      if (s.check) {
        for (const c of s.check.by) m.set(c.id, i);
        m.set(s.check.id, i);
      }
    } else m.set(s.id, i);
  });
  return m;
}

/**
 * The layout a plan runs as (§7.0). Each step's work goes to every farmer of
 * the next step; a check reviews the step's farmer and can send it back; the
 * lead puts it together. Positions follow the auto-layout rule of §7.5 so the
 * read-only view can draw any plan.
 */
export function planToLayout(p: CrewPlan): Layout {
  const nodes: Record<string, unknown>[] = [];
  const edges: LayoutEdge[] = [];
  const path = (from: string, to: string) => edges.push({ from, to, kind: "path" });
  let col = 0;
  const place = (count: number): [number, number][] => {
    const x = 1 + 3 * col++;
    return Array.from({ length: count }, (_, i) => [x, Math.max(1, 6 + 2 * i - (count - 1))] as [number, number]);
  };

  const g = p.goal;
  nodes.push(compact({ id: g.id, type: "seed_shed", pos: place(1)[0], label: g.label, config: { brain_notes: g.brain_notes, brain_search: g.brain_search, ask_user_fields: g.ask_user_fields } }));
  let frontier = [out(g.id)];

  for (const s of p.steps) {
    if (s.kind === "work") {
      const at = place(s.farmers.length);
      s.farmers.forEach((f, i) => {
        const { id: fid, label: fl, ...config } = f;
        nodes.push(compact({ id: fid, type: "plot", pos: at[i], label: fl, config: compact(config) }));
        for (const ref of frontier) path(ref, `${fid}.in`);
      });
      let outs = s.farmers.map((f) => out(f.id));
      if (s.check) {
        const c = s.check;
        const hutsAt = place(c.by.length);
        c.by.forEach((h, i) => {
          const { id: hid, label: hl, ...config } = h;
          nodes.push(compact({ id: hid, type: "inspector_hut", pos: hutsAt[i], label: hl, config: compact(config) }));
          for (const f of s.farmers) path(out(f.id), `${hid}.in`);
        });
        nodes.push(
          compact({
            id: c.id,
            type: "rain_gauge",
            pos: place(1)[0],
            label: c.label,
            config: compact({ condition: c.good_enough, max_iterations: c.send_back_max, on_exhausted: c.if_never }),
          }),
        );
        for (const h of c.by) path(out(h.id), `${c.id}.review`);
        if (c.by[0]) path(out(c.by[0].id, "through"), `${c.id}.in`);
        if (s.farmers[0]) edges.push({ from: out(c.id, "retry"), to: `${s.farmers[0].id}.in`, kind: "channel" });
        outs = [out(c.id, "pass")];
      }
      frontier = outs;
    } else if (s.kind === "talk_it_over") {
      const { kind: _k, id: tid, label: tl, ...config } = s;
      nodes.push(compact({ id: tid, type: "long_table", pos: place(1)[0], label: tl, config }));
      for (const ref of frontier) path(ref, `${tid}.in`);
      frontier = frontier.map((_, i) => out(tid, `out_${i + 1}`));
    } else {
      const { kind: _k, id: bid, label: bl, ...config } = s;
      nodes.push(compact({ id: bid, type: "barn", pos: place(1)[0], label: bl, config: compact({ ...config, agent: p.lead }) }));
      for (const ref of frontier) path(ref, `${bid}.in`);
      frontier = [out(bid)];
    }
  }

  const raw = compact({
    schema: LAYOUT_SCHEMA_ID,
    id: p.id,
    name: p.name,
    description: p.description,
    grid: { w: Math.max(16, 3 * col + 1), h: 12 },
    limits: p.limits,
    meta: { ...(p.meta ?? {}), crew: [...p.crew] },
    nodes,
    edges,
  });
  const r = parseLayout(raw);
  if (!r.ok) throw new Error(`planToLayout produced an invalid layout: ${r.issues[0]?.message ?? "unknown"}`);
  return r.layout;
}

// ---- layout → plan ----

export type LayoutToPlan = { ok: true; plan: CrewPlan } | { ok: false; reason: string };

/** Fields of a node's label, only when set. */
const lbl = (n: LayoutNode) => (n.label !== undefined ? { label: n.label } : {});

/**
 * The plan for a layout that has the plan shape: goal → steps → put it
 * together, each step handing everything to the next. Anything else (custom
 * wiring, Decide which way, Ask me before sending) is refused with a reason,
 * and the layout opens read-only. The answer is checked by compiling it back:
 * a layout fits only if `planToLayout` gives exactly its hash.
 */
export function layoutToPlan(raw: unknown): LayoutToPlan {
  const parsed = parseLayout(raw);
  if (!parsed.ok) return { ok: false, reason: "The file is not a valid plan." };
  const l = parsed.layout;
  const byId = new Map(l.nodes.map((n) => [n.id, n]));
  const paths = l.edges.filter((e) => e.kind === "path");
  const fail = (reason: string): LayoutToPlan => ({ ok: false, reason });

  const other = l.nodes.find((n) => n.type === "crossroads" || n.type === "market_stall");
  if (other) return fail(other.type === "crossroads" ? "It decides which way to go, which plans can show from M4." : "It asks you before sending, which plans can show from M4.");
  const seeds = l.nodes.filter((n) => n.type === "seed_shed");
  if (seeds.length !== 1) return fail("It does not have exactly one goal.");
  const seed = seeds[0]!;

  /** Nodes fed (on their `in` port) from any of these refs, in layout order. */
  const consumers = (refs: string[]) => {
    const set = new Set(paths.filter((e) => refs.includes(e.from) && splitRef(e.to).port === "in").map((e) => splitRef(e.to).node));
    return l.nodes.filter((n) => set.has(n.id));
  };

  const steps: PlanStep[] = [];
  const used = new Set([seed.id]);
  let lead: string | null = null;
  let frontier = [out(seed.id)];
  for (let guard = 0; guard < 32 && frontier.length; guard++) {
    const cons = consumers(frontier);
    if (!cons.length) break;
    if (cons.some((n) => used.has(n.id))) return fail("Its work goes round in a way plans cannot show.");
    if (cons.every((n) => n.type === "plot")) {
      const plots = cons as Extract<LayoutNode, { type: "plot" }>[];
      plots.forEach((n) => used.add(n.id));
      const step: WorkStep = { kind: "work", farmers: plots.map((n) => ({ id: n.id, ...lbl(n), ...n.config })) };
      let outs = plots.map((n) => out(n.id));
      const next = consumers(outs);
      if (next.length && next.every((n) => n.type === "inspector_hut")) {
        const huts = next as Extract<LayoutNode, { type: "inspector_hut" }>[];
        const gaugeId = paths.find((e) => e.from === out(huts[0]!.id) && splitRef(e.to).port === "review")?.to;
        const gauge = gaugeId ? byId.get(splitRef(gaugeId).node) : undefined;
        if (!gauge || gauge.type !== "rain_gauge") return fail("A check in it has no pass-or-send-back rule.");
        huts.forEach((n) => used.add(n.id));
        used.add(gauge.id);
        step.check = compact({
          id: gauge.id,
          ...lbl(gauge),
          by: huts.map((n) => ({ id: n.id, ...lbl(n), ...n.config })),
          good_enough: gauge.config.condition,
          send_back_max: gauge.config.max_iterations,
          if_never: gauge.config.on_exhausted,
        }) as Check;
        outs = [out(gauge.id, "pass")];
      }
      steps.push(step);
      frontier = outs;
    } else if (cons.length === 1 && cons[0]!.type === "long_table") {
      const t = cons[0]!;
      used.add(t.id);
      steps.push({ kind: "talk_it_over", id: t.id, ...lbl(t), ...t.config });
      frontier = frontier.map((_, i) => out(t.id, `out_${i + 1}`));
    } else if (cons.length === 1 && cons[0]!.type === "barn") {
      const b = cons[0]!;
      used.add(b.id);
      const { agent, ...config } = b.config;
      lead = agent;
      steps.push(compact({ kind: "put_together" as const, id: b.id, ...lbl(b), ...config }) as TogetherStep);
      frontier = [];
    } else {
      return fail("One of its steps mixes kinds of work in a way plans cannot show.");
    }
  }
  if (!lead) return fail("It never puts the work together.");
  const unused = l.nodes.find((n) => !used.has(n.id));
  if (unused) return fail("Part of its work is wired in a way plans cannot show.");

  const agents: string[] = [];
  for (const s of steps) {
    if (s.kind !== "work") continue;
    for (const f of s.farmers) if (f.agent) agents.push(f.agent);
    for (const c of s.check?.by ?? []) if (c.agent) agents.push(c.agent);
  }
  agents.push(lead);
  const metaCrew = l.meta?.crew;
  const crew =
    Array.isArray(metaCrew) && metaCrew.every((x) => typeof x === "string") && agents.every((a) => metaCrew.includes(a)) ? [...new Set(metaCrew as string[])] : [...new Set(agents)];
  const meta = { ...(l.meta ?? {}) };
  delete meta.crew;

  const r = parsePlan(
    compact({
      schema: PLAN_SCHEMA_ID,
      id: l.id,
      name: l.name,
      description: l.description,
      limits: l.limits,
      meta: Object.keys(meta).length ? meta : undefined,
      goal: { id: seed.id, ...lbl(seed), ...(seed.type === "seed_shed" ? seed.config : {}) },
      crew,
      lead,
      steps,
    }),
  );
  if (!r.ok) return fail("It does not read as a plan.");
  const back = planToLayout(r.plan);
  if (layoutHash(back) !== layoutHash(l) || back.nodes.length !== l.nodes.length) return fail("Some of its work is wired in a way plans cannot show.");
  return { ok: true, plan: r.plan };
}

// ---- reading a plan ----

/** The farmers who do the work of a step (not the checkers). */
export function stepAgents(s: PlanStep, plan: CrewPlan): string[] {
  if (s.kind === "work") return s.farmers.map((f) => f.agent).filter((a): a is string => !!a);
  if (s.kind === "put_together") return [plan.lead];
  return [];
}

/** Everyone who works in the plan, in the order they first appear, lead last. */
export function workingCrew(p: CrewPlan): string[] {
  const out: string[] = [];
  for (const s of p.steps) {
    if (s.kind !== "work") continue;
    for (const f of s.farmers) if (f.agent) out.push(f.agent);
    for (const c of s.check?.by ?? []) if (c.agent) out.push(c.agent);
  }
  out.push(p.lead);
  return [...new Set(out)];
}
