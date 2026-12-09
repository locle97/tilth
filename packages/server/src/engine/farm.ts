/**
 * The wave engine (design §8). A job runs its compiled plan wave by wave:
 * every ready node of a wave starts at once, and agent runs share a farm-wide
 * concurrency limit (default 3, at most 4). When the last node of a wave
 * finishes, the engine is at a wave boundary: messages written in that wave
 * become deliverable, gates and the budget are checked, and the next wave
 * starts.
 *
 * Where the job stands is always derived from the job board, never from memory:
 * a node is done when it has a succeeded or skipped run for its current loop
 * iteration, and a loop's iteration is the number of times its gauge said
 * "retry". So a restart, a pause or a resume all re-enter the same loop below.
 *
 * Rules carried over from M1:
 *  - Finished nodes are never re-run (§8.3 recovery).
 *  - On start-up, a `running` node run is marked failed (interrupted) and the
 *    node is re-queued as a new attempt; its recorded tokens are kept.
 *  - A crash or timeout is retried once after 5 s; a usage limit pauses (§8.6).
 *  - Agents never write files; the engine files every artifact (§9.4).
 */
import {
  DEFAULT_MAX_TURNS,
  MAX_NODES,
  emptyLayout,
  engineIssues,
  layoutHash,
  SOLO_BLUEPRINT_ID,
  STARTER_BLUEPRINTS,
  checkAllowlist,
  compile,
  isReviewable,
  normaliseTool,
  parseLayout,
  ruleHolds,
  starterBlueprint,
  summarisePlan,
  type AgentRunner,
  type BlueprintView,
  type ExecutionPlan,
  type JobDetail,
  type JobStatus,
  type Layout,
  type LayoutNode,
  type LiveMessage,
  type ModelTier,
  type NodeOf,
  type NodeRunView,
  type NodeType,
  type PartialInfo,
  type PauseReason,
  type PlanLoop,
  type PlanSummary,
  type ReviewMeta,
  type RosterEntry,
  type RunEvent,
  type RunResult,
  type Issue,
  checkPlan,
  formatTokens,
  layoutToPlan,
  planToLayout,
  parsePlan,
  type PlanCheck,
  type PlanProblem,
} from "@tilth/shared";
import { brainJoin, sha256, type Brain } from "../brain/brain.ts";
import type { NotesIndex } from "../brain/notes-index.ts";
import type { NewArtifact, Store } from "../db/store.ts";
import { loadFarmhands, loadFarmRules, type Farmhand } from "../farm/farmhands.ts";
import {
  REPAIR_PROMPT,
  REVIEW_CONTRACT,
  assemblePrompt,
  contractFor,
  extractMessages,
  fenced,
  type AssembledPrompt,
  type DeliveredNote,
  type InputPiece,
  type NoteContent,
} from "../farm/prompt.ts";
import { loadSeedPacket } from "../farm/seed-shed.ts";
import { renderBoard } from "./board.ts";
import { parseReview } from "./review.ts";
import { FarmError, Semaphore, firstWords, frontMatter, localDate, slugify, stripFrontMatter, wordCount } from "./util.ts";

export { FarmError, localDate, slugify } from "./util.ts";

export const MAX_TASK_CHARS = 4_000;
export const MAX_NOTE_CHARS = 2_000;
/** Attempts per node per iteration, across retries and restarts. */
export const MAX_ATTEMPTS = 4;
export const DEFAULT_CONCURRENCY = 3;
export const MAX_CONCURRENCY = 4;
/** Board digest cap for `board: full` (§8.3): about 3,000 tokens. */
export const DIGEST_CHAR_CAP = 12_000;
export const QUALITY_FLAG = "quality_gate_not_met";

export interface FarmOptions {
  store: Store;
  brain: Brain;
  index: NotesIndex;
  runner: AgentRunner;
  /** Agent runs at once across the farm. Default 3, at most 4 (§8.1). */
  concurrency?: number;
  /** Delay before retrying a crashed or timed-out run. Default 5 s (§8.6). */
  retryDelayMs?: number;
  /** Overrides every node's timeout (tests). */
  timeoutMs?: number;
  now?: () => Date;
  log?: (msg: string) => void;
  /**
   * Dry runs only: decides a Rain Gauge's outcome instead of its rule (true =
   * satisfied, undefined = use the rule). The user picks these in "Walk the fields".
   */
  gaugeOverride?: (gaugeId: string, iteration: number) => boolean | undefined;
}

type Outcome =
  | { kind: "ok" }
  | { kind: "skipped"; reason: string }
  | { kind: "failed"; error: string }
  | { kind: "paused"; reason: PauseReason; error?: string; resetsAt?: string | null }
  | { kind: "blocked" }
  | { kind: "cancelled" };

interface ArtifactRow {
  id: string;
  nodeId: string;
  path: string;
  kind: string;
  port: string;
  meta: Record<string, unknown>;
}

interface Resolved {
  port: string;
  from: string;
  fromPort: string;
  artifact: ArtifactRow;
  flags: string[];
  author: string;
  label: string;
}

interface Ctx {
  id: string;
  task: string;
  folder: string;
  layout: Layout;
  plan: ExecutionPlan;
  nodes: Map<string, LayoutNode>;
  hands: Map<string, Farmhand>;
  farmRules: string[];
  budget: number;
  finishEarly: boolean;
  loopOf: Map<string, PlanLoop>;
  /** Highest estimate of each in-flight run, held against the budget. */
  reserved: Map<string, number>;
  step: number;
  seedNotes: NoteContent[] | null;
  capReported: boolean;
}

interface AgentSpec {
  /** Run id in the plan (a Long Table step is `<table>.r<round>.<seat>`). */
  nodeId: string;
  nodeType: NodeType;
  iteration: number;
  revision: number;
  hand: Farmhand;
  tier: ModelTier;
  tools: string[];
  timeoutMs: number;
  onFail: "halt" | "skip" | "retry_then_skip";
  estimateHigh: number;
  allowOverBudget?: boolean;
  buildPrompt: (runId: string) => Promise<AssembledPrompt>;
  /** Files the run's output; returns the artifact and any meta for the run row. */
  finalize: (text: string, runId: string) => Promise<{ artifact: NewArtifact; meta?: Record<string, unknown> }>;
}

export class Farm {
  private readonly o: Required<Omit<FarmOptions, "log" | "timeoutMs" | "gaugeOverride">> & {
    log: (m: string) => void;
    timeoutMs: number | undefined;
    gaugeOverride: FarmOptions["gaugeOverride"];
  };
  private readonly drives = new Map<string, Promise<void>>();
  private readonly activeRuns = new Map<string, Set<string>>();
  private readonly cancelled = new Set<string>();
  private readonly live = new Set<(m: LiveMessage) => void>();
  private readonly sem: Semaphore;

  constructor(opts: FarmOptions) {
    this.o = {
      retryDelayMs: 5_000,
      concurrency: DEFAULT_CONCURRENCY,
      now: () => new Date(),
      log: () => {},
      ...opts,
      timeoutMs: opts.timeoutMs,
      gaugeOverride: opts.gaugeOverride,
    };
    this.sem = new Semaphore(Math.max(1, Math.min(MAX_CONCURRENCY, this.o.concurrency)));
  }

  get store(): Store {
    return this.o.store;
  }

  get brain(): Brain {
    return this.o.brain;
  }

  onLive(fn: (m: LiveMessage) => void): () => void {
    this.live.add(fn);
    return () => this.live.delete(fn);
  }

  async farmhands(): Promise<Farmhand[]> {
    return loadFarmhands(this.o.brain);
  }

  private async roster(): Promise<RosterEntry[]> {
    return (await this.farmhands()).map((h) => ({ id: h.id, tools: h.tools, preferredTier: h.preferredTier }));
  }

  // ---- Blueprints and estimates ----

  private context(roster: RosterEntry[]) {
    return { roster, observed: this.o.store.observedCosts() };
  }

  /** Saved Blueprints from `Brain/Blueprints/`, raw. A file that is not JSON is listed with its problem. */
  private async savedRaw(): Promise<{ id: string; raw: unknown; error?: string }[]> {
    const files = await this.o.brain.readBlueprints();
    return files.map(({ id, text }) => {
      try {
        return { id, raw: JSON.parse(text) as unknown };
      } catch (e) {
        return { id, raw: null, error: `Blueprints/${id}.json is not valid JSON: ${(e as Error).message}` };
      }
    });
  }

  /** A starter or saved Blueprint by id, as raw JSON; Solo's plot takes the chosen farmhand. */
  private async bind(blueprintId: string, agent?: string): Promise<Record<string, unknown>> {
    const raw = starterBlueprint(blueprintId) ?? ((await this.savedRaw()).find((b) => b.id === blueprintId)?.raw as Record<string, unknown> | undefined) ?? null;
    if (!raw || typeof raw !== "object") throw new FarmError(404, `No plan called "${blueprintId}".`);
    if (blueprintId === SOLO_BLUEPRINT_ID && agent) {
      const plot = (raw.nodes as { id: string; config: Record<string, unknown> }[]).find((n) => n.id === "plot");
      if (plot) plot.config.agent = agent;
    }
    return raw;
  }

  private view(raw: unknown, source: "starter" | "saved", roster: RosterEntry[], fileId?: string, error?: string): BlueprintView {
    const r = compile(raw, this.context(roster));
    const issues = [...r.issues, ...(r.layout ? engineIssues(r.layout) : [])];
    if (error) issues.unshift({ rule: "V00", level: "error", message: error });
    const rawName = (raw as { name?: unknown } | null)?.name;
    const l = r.layout ?? { ...emptyLayout(fileId ?? "unknown", typeof rawName === "string" ? rawName : (fileId ?? "unknown")), nodes: [] };
    const asPlan = r.layout ? layoutToPlan(r.layout) : { ok: false as const, reason: error ?? "The file is not a valid plan." };
    return {
      id: fileId ?? l.id,
      name: l.name || fileId || l.id,
      description: l.description ?? "",
      source,
      layout: l,
      hash: r.layout ? layoutHash(r.layout) : null,
      plan: r.plan ? summarisePlan(r.plan) : null,
      issues,
      crew: asPlan.ok ? asPlan.plan : null,
      readOnlyReason: asPlan.ok ? null : asPlan.reason,
    };
  }

  /** The six starters, then the owner's saved Blueprints (§11 M3: Blueprint library). */
  async blueprints(): Promise<BlueprintView[]> {
    const roster = await this.roster();
    const starters = STARTER_BLUEPRINTS.map((raw) => this.view(raw, "starter", roster));
    const saved = (await this.savedRaw()).map((b) => this.view(b.raw, "saved", roster, b.id, b.error));
    return [...starters, ...saved];
  }

  /**
   * The check the editor runs live, done again with the server's roster: the
   * full validator plus "can the engine run every building yet". Start is
   * allowed exactly when this says ok (§5.3).
   */
  async checkLayout(raw: unknown): Promise<{ ok: boolean; layout: Layout | null; plan: ExecutionPlan | null; issues: Issue[] }> {
    const r = compile(raw, this.context(await this.roster()));
    const issues = [...r.issues, ...(r.layout ? engineIssues(r.layout) : [])];
    return { ok: r.ok && !issues.some((i) => i.level === "error"), layout: r.layout, plan: r.plan, issues };
  }

  /**
   * "Ready to start" for a plan (§5.2): the same shared check the editor runs
   * live, with the server's roster. Start is allowed exactly when it says ok.
   */
  async checkPlan(raw: unknown): Promise<PlanCheck> {
    return checkPlan(raw, this.context(await this.roster()));
  }

  async estimate(blueprintId = SOLO_BLUEPRINT_ID, agent?: string, layout?: unknown, plan?: unknown): Promise<{ plan: PlanSummary | null; issues: Issue[]; problems?: PlanProblem[] }> {
    if (plan !== undefined) {
      const c = await this.checkPlan(plan);
      return { plan: c.plan ? summarisePlan(c.plan) : null, issues: c.issues, problems: c.problems };
    }
    const r = await this.checkLayout(layout ?? (await this.bind(blueprintId, agent)));
    return { plan: r.plan ? summarisePlan(r.plan) : null, issues: r.issues };
  }

  /** Saves a plan: stored as the layout it compiles to, so the engine and older files need nothing new. */
  async savePlan(raw: unknown): Promise<BlueprintView> {
    const p = parsePlan(raw);
    if (!p.ok) throw new FarmError(400, p.message);
    return this.saveBlueprint(planToLayout(p.plan));
  }

  /**
   * Saves a layout as a Blueprint in `Brain/Blueprints/<id>.json`. Saving the
   * same id again replaces it (that is how an edited Blueprint is kept). The
   * stored layout is the normalised one, so it reloads to the same hash.
   * Starters stay as shipped: duplicate one to change it.
   */
  async saveBlueprint(raw: unknown): Promise<BlueprintView> {
    const parsed = parseLayout(raw);
    if (!parsed.ok) throw new FarmError(400, parsed.issues[0]?.message ?? "Not a layout.");
    const l = parsed.layout;
    if (!/^[a-z][a-z0-9_-]{0,63}$/.test(l.id)) throw new FarmError(400, "A plan id must be a short lower-case slug.");
    if (starterBlueprint(l.id)) throw new FarmError(409, `"${l.name || l.id}" is a starter plan and stays as shipped. Edit makes your own copy.`);
    if (!l.name.trim()) throw new FarmError(400, "Give the plan a name.");
    if (l.nodes.length > MAX_NODES) throw new FarmError(400, `A plan is limited to ${MAX_NODES} parts; this one has ${l.nodes.length}.`);
    // Hard rule: an outbound action always asks first (V08), whatever the file said.
    for (const n of l.nodes) if (n.type === "market_stall") n.config.gate = "user";
    l.meta = { ...(l.meta ?? {}), saved_at: this.o.now().toISOString() };
    await this.o.brain.writeBlueprint(l.id, `${JSON.stringify(l, null, 2)}\n`);
    return this.view(l, "saved", await this.roster());
  }

  /** Takes a saved Blueprint out of the library; its file moves to `Blueprints/_removed/`. */
  async removeBlueprint(id: string): Promise<void> {
    if (starterBlueprint(id)) throw new FarmError(409, "Starter plans cannot be removed.");
    if (!(await this.savedRaw()).some((b) => b.id === id)) throw new FarmError(404, `No saved plan called "${id}".`);
    await this.o.brain.retireBlueprint(id, this.o.now().toISOString());
  }

  // ---- user actions ----

  async createJob(task: string, agent?: string, opts: { blueprint?: string; layout?: unknown; plan?: unknown; budget?: number } = {}): Promise<string> {
    const t = task.trim();
    if (!t) throw new FarmError(400, "Type a task first.");
    if (t.length > MAX_TASK_CHARS) throw new FarmError(400, `Tasks are limited to ${MAX_TASK_CHARS} characters.`);
    const hands = await this.farmhands();
    if (agent && !hands.some((h) => h.id === agent)) throw new FarmError(400, `No farmer called "${agent}". Pick one of: ${hands.map((h) => h.id).join(", ")}.`);
    let r: { ok: boolean; layout: Layout | null; plan: ExecutionPlan | null };
    if (opts.plan !== undefined) {
      const c = await this.checkPlan(opts.plan);
      if (!c.ok || !c.plan || !c.layout) {
        const errs = c.problems.filter((i) => i.level === "error").map((i) => i.message);
        throw new FarmError(400, `This plan can't start yet. ${errs.join(" ")}`);
      }
      r = c;
    } else {
      const raw = opts.layout ?? (await this.bind(opts.blueprint ?? SOLO_BLUEPRINT_ID, agent));
      const c = await this.checkLayout(raw);
      if (!c.ok || !c.plan || !c.layout) {
        const errs = c.issues.filter((i) => i.level === "error").map((i) => `${i.rule}: ${i.message}`);
        throw new FarmError(400, `This layout cannot run yet. ${errs.join(" ")}`);
      }
      r = c;
    }
    if (!r.plan || !r.layout) throw new FarmError(400, "This plan can't start yet.");
    const blueprintId = opts.layout || opts.plan !== undefined ? r.layout.id : (opts.blueprint ?? SOLO_BLUEPRINT_ID);
    let budget = r.plan.budget;
    if (opts.budget !== undefined) {
      if (!Number.isFinite(opts.budget) || opts.budget <= 0) throw new FarmError(400, "The spending limit must be a positive number of tokens.");
      if (opts.budget > 100) throw new FarmError(400, "A job's spending limit is at most 1M tokens.");
      budget = opts.budget;
    }
    const lead = agent ?? (r.layout.nodes.find((n) => n.type === "plot") as NodeOf<"plot"> | undefined)?.config.agent ?? "foreman";
    const date = localDate(this.o.now());
    const slug = slugify(t);
    const folder = await this.o.brain.createJobFolder(`${date}-${slug}`);
    const id = `job_${date}_${slug.slice(0, 24)}_${Math.random().toString(16).slice(2, 6)}`;
    this.o.store.createJob({ id, task: t, agent: lead, folder, layout: r.layout, plan: r.plan, blueprintId, budget });
    this.start(id);
    return id;
  }

  async accept(jobId: string): Promise<string> {
    const job = this.requireJob(jobId);
    if (!isReviewable(job.status)) throw new FarmError(409, `Only a delivered or partial job can be accepted (this one is ${job.status}).`);
    const detail = await this.job(jobId);
    if (!detail?.deliverable) throw new FarmError(409, "This job has no deliverable to accept.");
    const date = localDate(this.o.now());
    const name = job.folder.split("/").pop()!;
    const body = stripFrontMatter(detail.deliverable.text);
    const filed = await this.o.brain.writeNew(
      `Inbox/${name}.md`,
      frontMatter({ tilth_job: job.id, blueprint: detail.blueprintName ?? "Solo", farmhand: job.agent, task: job.task, accepted: date, ...(detail.partial ? { partial: true } : {}) }) + body,
    );
    await this.o.brain.appendLine(
      `Daily/${date}.md`,
      `- Accepted [[${filed.replace(/\.md$/, "")}]] (${detail.blueprintName ?? "Solo"}${detail.partial ? ", partial" : ""}): ${job.task.replace(/\s+/g, " ").slice(0, 120)}`,
      `# ${date}\n\n## Harvest log`,
    );
    this.o.store.markAccepted(jobId, filed);
    await this.o.index.indexFile(filed).catch(() => false);
    await this.writeBoard(jobId);
    return filed;
  }

  async revise(jobId: string, note: string): Promise<number> {
    const n = note.trim();
    if (!n) throw new FarmError(400, "Say what to change after revise:");
    if (n.length > MAX_NOTE_CHARS) throw new FarmError(400, `Revision notes are limited to ${MAX_NOTE_CHARS} characters.`);
    const job = this.requireJob(jobId);
    if (!isReviewable(job.status)) throw new FarmError(409, `Only a delivered or partial job can be revised (this one is ${job.status}).`);
    const rev = this.o.store.addRevision(jobId, n);
    this.start(jobId);
    return rev;
  }

  async cancel(jobId: string): Promise<void> {
    const job = this.requireJob(jobId);
    if (!["planned", "running", "paused"].includes(job.status)) throw new FarmError(409, `This job is already ${job.status}.`);
    this.cancelled.add(jobId);
    for (const run of this.activeRuns.get(jobId) ?? []) await this.o.runner.cancel(run);
    if (!this.drives.has(jobId)) {
      this.o.store.interruptRuns(jobId);
      this.o.store.setJobStatus(jobId, "cancelled");
      await this.writeBoard(jobId);
    }
  }

  async resume(jobId: string): Promise<void> {
    const job = this.requireJob(jobId);
    if (job.status !== "paused") throw new FarmError(409, `Only a paused job can be resumed (this one is ${job.status}).`);
    this.start(jobId);
  }

  /**
   * Raises (or lowers) a job's budget cap. Raising the cap of a job paused at
   * its cap carries on at once ("raise cap and go on", §8.7); if the next
   * step still does not fit, the job simply pauses again.
   */
  async setBudget(jobId: string, buckets: number): Promise<void> {
    const job = this.requireJob(jobId);
    if (!Number.isFinite(buckets) || buckets <= 0 || buckets > 100) throw new FarmError(400, "A job's spending limit must be more than 0 and at most 1M tokens.");
    const raised = buckets > job.budget;
    this.o.store.setBudget(jobId, buckets);
    if (raised && job.status === "paused" && job.pauseReason === "budget_cap") this.start(jobId);
  }

  /** At a budget cap: skip what has not run and go straight to the Barn with what exists (§8.7). */
  async finishEarly(jobId: string): Promise<void> {
    const job = this.requireJob(jobId);
    if (job.status !== "paused") throw new FarmError(409, `Only a paused job can finish early (this one is ${job.status}).`);
    this.o.store.setFinishEarly(jobId);
    this.start(jobId);
  }

  /** Start-up recovery: interrupted runs become failed attempts and their jobs carry on. */
  recover(): string[] {
    const ids = this.o.store.unfinishedJobs();
    for (const id of ids) {
      const n = this.o.store.interruptRuns(id);
      this.o.log(`Recovering ${id} (${n} interrupted run${n === 1 ? "" : "s"})`);
      this.start(id);
    }
    return ids;
  }

  /** Waits for a job's current drive to settle (tests, shutdown). */
  async settled(jobId: string): Promise<void> {
    await this.drives.get(jobId);
  }

  async idle(): Promise<void> {
    await Promise.all([...this.drives.values()]);
  }

  async job(jobId: string): Promise<JobDetail | null> {
    const d = this.o.store.jobDetail(jobId);
    if (!d) return null;
    const { deliverableArtifactId, ...rest } = d;
    const art = d.artifacts.find((a) => a.id === deliverableArtifactId);
    let deliverable: JobDetail["deliverable"] = null;
    if (art) {
      const text = await this.o.brain.read(art.path).catch(() => "(The deliverable file is missing from the Brain folder.)");
      deliverable = { ...art, text };
    }
    return { ...rest, deliverable };
  }

  // ---- driving a job ----

  private requireJob(jobId: string) {
    const j = this.o.store.jobRow(jobId);
    if (!j) throw new FarmError(404, `No job ${jobId}`);
    return j;
  }

  private start(jobId: string): void {
    if (this.drives.has(jobId)) return;
    this.cancelled.delete(jobId);
    const p = this.drive(jobId)
      .catch(async (e: unknown) => {
        this.o.log(`Job ${jobId} crashed: ${(e as Error).stack ?? e}`);
        try {
          this.o.store.interruptRuns(jobId);
          this.o.store.setJobStatus(jobId, "failed", { error: e instanceof FarmError ? e.message : `Internal error: ${(e as Error).message}` });
          await this.writeBoard(jobId);
        } catch {
          /* store closed */
        }
      })
      .finally(() => this.drives.delete(jobId));
    this.drives.set(jobId, p);
  }

  private async load(jobId: string): Promise<Ctx> {
    const row = this.requireJob(jobId);
    let rawLayout = JSON.parse(row.layoutJson) as Record<string, unknown>;
    // M1 jobs stored a fixed layout; they run as Solo with their farmhand.
    if (rawLayout.id === "bp_solo_m1") rawLayout = await this.bind(SOLO_BLUEPRINT_ID, row.agent);
    const parsed = parseLayout(rawLayout);
    if (!parsed.ok) throw new FarmError(400, `The job's layout is unreadable: ${parsed.issues[0]?.message}`);
    let plan = JSON.parse(row.planJson) as ExecutionPlan;
    if (!plan?.nodes || !plan.waves?.length || !plan.inputs) {
      const r = compile(parsed.layout);
      if (!r.plan) throw new FarmError(400, "The job's layout no longer compiles.");
      plan = r.plan;
    }
    const hands = new Map((await this.farmhands()).map((h) => [h.id, h]));
    const loopOf = new Map<string, PlanLoop>();
    for (const l of plan.loops) for (const id of l.body) loopOf.set(id, l);
    return {
      id: row.id,
      task: row.task,
      folder: row.folder,
      layout: parsed.layout,
      plan,
      nodes: new Map(parsed.layout.nodes.map((n) => [n.id, n])),
      hands,
      farmRules: await loadFarmRules(this.o.brain),
      budget: row.budget > 0 ? row.budget : plan.budget,
      finishEarly: row.finishEarly,
      loopOf,
      reserved: new Map(),
      step: row.waveStep,
      seedNotes: null,
      capReported: false,
    };
  }

  private async drive(jobId: string): Promise<void> {
    const ctx = await this.load(jobId);
    this.o.store.setJobStatus(jobId, "running");
    const waves = await this.driveWaves(ctx);
    if (waves !== "done") return;
    const revisions = this.o.store.revisions(jobId).length;
    for (let n = 1; n <= revisions; n++) {
      const out = await this.driveRevision(ctx, n);
      if (out !== "done") return;
    }
    await this.finishJob(ctx);
  }

  // -- state derived from the board --

  private loopIteration(runs: NodeRunView[], loop: PlanLoop): number {
    return runs.filter((r) => r.nodeId === loop.gauge && r.revision === 0 && r.status === "succeeded" && r.meta.outcome === "retry").length;
  }

  private iterOf(ctx: Ctx, runs: NodeRunView[], nodeId: string): number {
    const loop = ctx.loopOf.get(nodeId);
    return loop ? this.loopIteration(runs, loop) : 0;
  }

  private finished(runs: NodeRunView[], nodeId: string, iteration: number, revision = 0): NodeRunView | null {
    return runs.find((r) => r.nodeId === nodeId && r.iteration === iteration && r.revision === revision && (r.status === "succeeded" || r.status === "skipped")) ?? null;
  }

  private isDone(ctx: Ctx, runs: NodeRunView[], nodeId: string): boolean {
    return !!this.finished(runs, nodeId, this.iterOf(ctx, runs, nodeId));
  }

  /** Runs every wave that still has work. Returns "done", or "stopped" after it paused, failed or was cancelled. */
  private async driveWaves(ctx: Ctx): Promise<"done" | "stopped"> {
    const store = this.o.store;
    for (;;) {
      if (this.cancelled.has(ctx.id)) return this.stop(ctx, "cancelled");
      const runs = store.nodeRuns(ctx.id);
      const w = ctx.plan.waves.findIndex((wave) => wave.some((n) => !this.isDone(ctx, runs, n)));
      if (w < 0) return "done";
      let pending = ctx.plan.waves[w]!.filter((n) => !this.isDone(ctx, runs, n));

      if (ctx.finishEarly) {
        // Finish with what exists: skip remaining work; Barns still run with partial inputs.
        ctx.step = store.nextWaveStep(ctx.id);
        const skip = pending.filter((n) => ctx.nodes.get(n)!.type !== "barn");
        for (const n of skip) this.recordSkip(ctx, n, this.iterOf(ctx, runs, n), "skipped: finished early at the budget cap", 0, { finishedEarly: true });
        pending = pending.filter((n) => !skip.includes(n));
        if (!pending.length) continue;
      }

      ctx.step = store.nextWaveStep(ctx.id);
      store.appendEvent(ctx.id, "wave.started", { wave: w, step: ctx.step, nodes: pending });
      const outcomes = await Promise.all(pending.map((n) => this.runNode(ctx, n).catch((e: unknown): Outcome => ({ kind: "failed", error: `Internal error in ${n}: ${(e as Error).message}` }))));
      store.appendEvent(ctx.id, "wave.finished", { wave: w, step: ctx.step, outcomes: Object.fromEntries(pending.map((n, i) => [n, outcomes[i]!.kind])) });

      if (this.cancelled.has(ctx.id) || outcomes.some((o) => o.kind === "cancelled")) return this.stop(ctx, "cancelled");
      const failed = outcomes.find((o) => o.kind === "failed");
      if (failed && failed.kind === "failed") return this.stop(ctx, "failed", { error: failed.error });
      const paused = outcomes.find((o) => o.kind === "paused");
      if (paused && paused.kind === "paused") return this.stop(ctx, "paused", { pauseReason: paused.reason, error: paused.error ?? null, resetsAt: paused.resetsAt ?? null });
      if (outcomes.some((o) => o.kind === "blocked")) {
        const spent = store.committedBuckets(ctx.id);
        return this.stop(ctx, "paused", {
          pauseReason: "budget_cap",
          error: `The next step would go past this job's spending limit of ${formatTokens(ctx.budget)} tokens (${formatTokens(spent)} used). Raise the limit, finish with what exists, or cancel.`,
        });
      }
    }
  }

  private async stop(ctx: Ctx, status: JobStatus, extra: Parameters<Store["setJobStatus"]>[2] = {}): Promise<"stopped"> {
    this.o.store.setJobStatus(ctx.id, status, extra);
    await this.writeBoard(ctx.id);
    return "stopped";
  }

  private async finishJob(ctx: Ctx): Promise<void> {
    const store = this.o.store;
    const runs = store.nodeRuns(ctx.id);
    const detail = store.jobDetail(ctx.id)!;
    if (!detail.deliverableArtifactId) {
      const why = runs.filter((r) => r.revision === 0 && r.status === "skipped" && ctx.plan.terminals.includes(r.nodeId)).map((r) => r.error)[0];
      await this.stop(ctx, "failed", { error: `The farm produced no deliverable${why ? `: ${why}` : "."}` });
      return;
    }
    const missing: PartialInfo["missing"] = [];
    for (const id of Object.keys(ctx.plan.nodes)) {
      const r = this.finished(runs, id, this.iterOf(ctx, runs, id));
      if (r?.status === "skipped") missing.push({ node: id, label: this.labelOf(ctx, id), reason: r.error ?? "skipped" });
    }
    const deliverable = detail.artifacts.find((a) => a.id === detail.deliverableArtifactId);
    const delMeta = deliverable ? store.artifacts(ctx.id).find((a) => a.id === deliverable.id)?.meta : undefined;
    const flags = [...new Set((delMeta?.flags as string[] | undefined) ?? [])];
    const partial = missing.length || flags.length ? { missing, flags } : null;
    store.setPartial(ctx.id, partial);
    await this.stop(ctx, partial ? "done_partial" : "delivered");
  }

  private labelOf(ctx: Ctx, nodeId: string): string {
    const n = ctx.nodes.get(nodeId);
    const who = n ? (n.type === "plot" || n.type === "inspector_hut" || n.type === "barn" ? n.config.agent : null) : null;
    const name = who ? (ctx.hands.get(who)?.name ?? who) : null;
    return `${n?.label ?? nodeId}${name ? ` (${name})` : ""}`;
  }

  private recordSkip(ctx: Ctx, nodeId: string, iteration: number, reason: string, revision = 0, meta: Record<string, unknown> = {}): void {
    const store = this.o.store;
    const n = ctx.nodes.get(nodeId);
    const runId = store.createNodeRun({
      jobId: ctx.id,
      nodeId,
      nodeType: n?.type ?? null,
      iteration,
      revision,
      attempt: store.attempts(ctx.id, nodeId, iteration, revision) + 1,
      agent: null,
      tier: null,
      waveStep: ctx.step,
    });
    store.finishNodeRun(runId, { status: "skipped", error: reason, meta: { skipReason: reason, ...meta } });
  }

  // -- inputs --

  private artifactsByRun(ctx: Ctx): Map<string, ArtifactRow> {
    return new Map(this.o.store.artifacts(ctx.id).map((a) => [a.nodeRunId, { id: a.id, nodeId: a.nodeId, path: a.path, kind: a.kind, port: a.port, meta: a.meta }]));
  }

  /** What `nodeId.port` currently holds: an artifact, "skipped", or null when not produced yet. */
  private resolveOutput(ctx: Ctx, runs: NodeRunView[], arts: Map<string, ArtifactRow>, nodeId: string, port: string, depth = 0): { artifact: ArtifactRow; flags: string[] } | "skipped" | null {
    if (depth > 8) return null;
    const node = ctx.nodes.get(nodeId);
    if (!node) return null;
    const it = this.iterOf(ctx, runs, nodeId);
    const run = this.finished(runs, nodeId, it);
    if (!run) return null;
    if (run.status === "skipped") {
      // Finish with what exists: a step that never ran hands on the newest
      // piece that reached it, so a Relay stopped after Research still
      // delivers Research's work. The seed alone is not a piece.
      if (!run.meta.finishedEarly) return "skipped";
      for (const inp of ctx.plan.inputs[nodeId] ?? []) {
        const r = this.resolveOutput(ctx, runs, arts, inp.from, inp.fromPort, depth + 1);
        if (r && r !== "skipped" && r.artifact.kind !== "seed" && r.artifact.kind !== "review") return r;
      }
      return "skipped";
    }
    const own = () => {
      const a = arts.get(run.id);
      return a ? { artifact: a, flags: (a.meta.flags as string[] | undefined) ?? [] } : null;
    };
    const through = (inPort: string) => {
      const inp = ctx.plan.inputs[nodeId]?.find((i) => i.port === inPort);
      return inp ? this.resolveOutput(ctx, runs, arts, inp.from, inp.fromPort, depth + 1) : null;
    };
    switch (node.type) {
      case "inspector_hut":
        return port === "through" ? through("in") : own();
      case "rain_gauge": {
        const r = through("in");
        if (!r || r === "skipped") return r;
        return { artifact: r.artifact, flags: [...new Set([...r.flags, ...((run.meta.flags as string[] | undefined) ?? [])])] };
      }
      case "long_table": {
        const seat = Number(/^out_(\d+)$/.exec(port)?.[1] ?? 0);
        const rounds = Math.max(...ctx.plan.tableSteps.filter((s) => s.table === nodeId).map((s) => s.round), 1);
        const step = this.finished(runs, `${nodeId}.r${rounds}.${seat}`, it);
        if (!step) return null;
        if (step.status === "skipped") return "skipped";
        const a = arts.get(step.id);
        return a ? { artifact: a, flags: [] } : null;
      }
      default:
        return own();
    }
  }

  private resolveInputs(ctx: Ctx, nodeId: string): { pieces: Resolved[]; missing: { from: string; label: string }[]; seed: Resolved | null } {
    const runs = this.o.store.nodeRuns(ctx.id);
    const arts = this.artifactsByRun(ctx);
    const pieces: Resolved[] = [];
    const missing: { from: string; label: string }[] = [];
    let seed: Resolved | null = null;
    for (const inp of ctx.plan.inputs[nodeId] ?? []) {
      const r = this.resolveOutput(ctx, runs, arts, inp.from, inp.fromPort);
      if (!r || r === "skipped") {
        missing.push({ from: inp.from, label: this.labelOf(ctx, inp.from) });
        continue;
      }
      const src = ctx.nodes.get(r.artifact.nodeId.replace(/\.r\d+\.\d+$/, "")) ?? ctx.nodes.get(inp.from);
      const agentId = (r.artifact.meta.farmhand as string | undefined) ?? null;
      const res: Resolved = {
        port: inp.port,
        from: inp.from,
        fromPort: inp.fromPort,
        artifact: r.artifact,
        flags: r.flags,
        author: agentId ? (ctx.hands.get(agentId)?.name ?? agentId) : "the farm",
        label: r.artifact.kind === "review" ? `Review (${src?.label ?? inp.from})` : (src?.label ?? inp.from),
      };
      if (r.artifact.kind === "seed") seed = res;
      else pieces.push(res);
    }
    return { pieces, missing, seed };
  }

  private async bodyOf(path: string): Promise<string> {
    return stripFrontMatter(await this.o.brain.read(path).catch(() => "")).trim();
  }

  private async toInputPieces(pieces: Resolved[]): Promise<InputPiece[]> {
    return Promise.all(pieces.map(async (p) => ({ author: p.author, label: p.label, text: await this.bodyOf(p.artifact.path), flags: p.flags })));
  }

  private async seedNotes(ctx: Ctx): Promise<NoteContent[]> {
    if (ctx.seedNotes) return ctx.seedNotes;
    // Rebuild from what the Seed Shed recorded, so a restart sees the same notes.
    const seedArt = this.o.store.artifacts(ctx.id).find((a) => a.kind === "seed");
    const notes = (seedArt?.meta.notes as { path: string }[] | undefined) ?? [];
    const packet = await loadSeedPacket(this.o.brain, this.o.index, ctx.task, { pinned: notes.map((n) => n.path), topK: 0 });
    ctx.seedNotes = packet.contents;
    return ctx.seedNotes;
  }

  private team(ctx: Ctx, self: string): string[] {
    const ids = new Set<string>();
    for (const n of Object.values(ctx.plan.nodes)) if (n.agent && n.agent !== self) ids.add(n.agent);
    for (const s of ctx.plan.tableSteps) if (s.agent && s.agent !== self) ids.add(s.agent);
    return [...ids];
  }

  // -- nodes --

  private async runNode(ctx: Ctx, nodeId: string): Promise<Outcome> {
    const node = ctx.nodes.get(nodeId)!;
    const runs = this.o.store.nodeRuns(ctx.id);
    const it = this.iterOf(ctx, runs, nodeId);
    if (node.type === "seed_shed") return this.runSeed(ctx, node);
    const ins = this.resolveInputs(ctx, nodeId);
    switch (node.type) {
      case "plot": {
        if (ins.missing.length) return this.skip(ctx, nodeId, it, `skipped: its input from ${ins.missing.map((m) => m.label).join(", ")} did not arrive`);
        return this.runPlot(ctx, node, it, ins);
      }
      case "inspector_hut": {
        if (!ins.pieces.some((p) => p.port === "in")) return this.skip(ctx, nodeId, it, "skipped: nothing arrived to inspect");
        return this.runHut(ctx, node, it, ins);
      }
      case "rain_gauge":
        if (!ins.pieces.some((p) => p.port === "in")) return this.skip(ctx, nodeId, it, "skipped: nothing arrived to check");
        return this.runGauge(ctx, node, it, ins, runs);
      case "long_table":
        return this.runTable(ctx, node, it, ins);
      case "barn":
        return this.runBarn(ctx, node, ins);
      default:
        return { kind: "failed", error: `${node.type} buildings arrive in M4.` };
    }
  }

  private skip(ctx: Ctx, nodeId: string, iteration: number, reason: string): Outcome {
    this.recordSkip(ctx, nodeId, iteration, reason);
    return { kind: "skipped", reason };
  }

  private async runSeed(ctx: Ctx, node: NodeOf<"seed_shed">): Promise<Outcome> {
    const store = this.o.store;
    const runId = store.createNodeRun({ jobId: ctx.id, nodeId: node.id, nodeType: "seed_shed", attempt: store.attempts(ctx.id, node.id, 0) + 1, agent: null, tier: null, waveStep: ctx.step });
    store.startNodeRun(runId);
    const packet = await loadSeedPacket(this.o.brain, this.o.index, ctx.task, { pinned: node.config.brain_notes, topK: Math.max(0, Math.min(8, node.config.brain_search.top_k)) });
    ctx.seedNotes = packet.contents;
    store.appendEvent(ctx.id, "notes.loaded", { nodeRunId: runId, notes: packet.notes });
    const lines = [
      "# Seed packet",
      "",
      "## Task",
      "",
      ctx.task,
      "",
      "## Notes loaded from the Brain",
      "",
      ...(packet.notes.length
        ? packet.notes.map((n) => `- [[${n.path.replace(/\.md$/, "")}|${n.title}]] (${n.via}, ~${n.tokens} tokens${n.truncated ? ", cut to fit" : ""})`)
        : ["- None matched this task."]),
      "",
    ];
    const text = frontMatter({ tilth_job: ctx.id, node: node.id }) + lines.join("\n");
    const path = await this.writeArtifact(ctx.folder, node.id, text);
    store.finishNodeRun(runId, {
      status: "succeeded",
      artifact: { nodeRunId: runId, port: "out", kind: "seed", path, sha256: sha256(text), meta: { words: 0, notes: packet.notes, task: ctx.task } },
    });
    return { kind: "ok" };
  }

  private handFor(ctx: Ctx, agent: string | undefined): Farmhand | null {
    return agent ? (ctx.hands.get(agent) ?? null) : null;
  }

  private tierFor(model: string, hand: Farmhand): ModelTier {
    return model === "auto" ? hand.preferredTier : (model as ModelTier);
  }

  private toolsFor(listed: string[] | undefined, hand: Farmhand): string[] {
    if (!listed) return hand.tools;
    // Connector classes need the registry (M4); everything else must still pass hard rule 1.
    return [...new Set(listed.filter((t) => !t.startsWith("connector:")).map(normaliseTool))].filter((t) => checkAllowlist([t]).length === 0);
  }

  private timeout(s: number): number {
    return this.o.timeoutMs ?? Math.max(1, Math.min(900, s)) * 1000;
  }

  private fileName(nodeId: string, iteration: number, revision: number): string {
    return `${nodeId}${iteration ? `.${iteration}` : ""}${revision ? `.rev${revision}` : ""}`;
  }

  private async runPlot(ctx: Ctx, node: NodeOf<"plot">, it: number, ins: ReturnType<Farm["resolveInputs"]>, revision?: { n: number; previous: string; note: string }): Promise<Outcome> {
    const hand = this.handFor(ctx, node.config.agent);
    if (!hand) return { kind: "failed", error: `The farmer file for "${node.config.agent}" is gone from Brain/Hands.` };
    const rev = revision?.n ?? 0;
    let retry: { iteration: number; previous: string; reviews: { author: string; text: string }[] } | undefined;
    const loop = ctx.loopOf.get(node.id);
    if (!revision && loop && loop.target === node.id && it > 0) retry = await this.retryContext(ctx, node.id, loop, it);
    const inputs = await this.toInputPieces(ins.pieces);
    return this.runAgent(ctx, {
      nodeId: node.id,
      nodeType: "plot",
      iteration: it,
      revision: rev,
      hand,
      tier: this.tierFor(node.config.model, hand),
      tools: this.toolsFor(node.config.tools, hand),
      timeoutMs: this.timeout(node.config.timeout_s),
      onFail: node.config.on_fail,
      estimateHigh: ctx.plan.nodes[node.id]?.estimate.high ?? 0,
      buildPrompt: async (runId) =>
        assemblePrompt({
          hand,
          farmRules: ctx.farmRules,
          task: ctx.task,
          piece: node.config.piece,
          notes: ins.seed ? await this.seedNotes(ctx) : undefined,
          inputs,
          ...(retry ? { retry } : {}),
          ...(revision ? { revision } : {}),
          ...(node.config.board === "full" ? { boardDigest: await this.boardDigest(ctx) } : {}),
          notesForYou: this.deliverNotes(ctx, runId, node.id, hand.id, false),
          team: this.team(ctx, hand.id),
          today: localDate(this.o.now()),
        }),
      finalize: async (body, runId) => {
        const text = frontMatter({ tilth_job: ctx.id, node: node.id, farmhand: hand.id, iteration: it, ...(rev ? { revision: rev } : {}) }) + body;
        const path = await this.writeArtifact(ctx.folder, this.fileName(node.id, it, rev), text);
        return { artifact: { nodeRunId: runId, port: "out", kind: "piece", path, sha256: sha256(text), meta: { words: wordCount(body), farmhand: hand.id } } };
      },
    });
  }

  /** The loop target's last version plus the reviews that sent it back (§8.5 step 3). */
  private async retryContext(ctx: Ctx, target: string, loop: PlanLoop, it: number) {
    const runs = this.o.store.nodeRuns(ctx.id);
    const arts = this.artifactsByRun(ctx);
    const prevRun = this.finished(runs, target, it - 1);
    const previous = prevRun && arts.get(prevRun.id) ? await this.bodyOf(arts.get(prevRun.id)!.path) : "";
    const reviews: { author: string; text: string }[] = [];
    for (const inp of ctx.plan.inputs[loop.gauge] ?? []) {
      if (inp.port !== "review") continue;
      const r = this.finished(runs, inp.from, it - 1);
      const a = r ? arts.get(r.id) : undefined;
      if (!a) continue;
      const who = (a.meta.farmhand as string | undefined) ?? inp.from;
      reviews.push({ author: ctx.hands.get(who)?.name ?? who, text: await this.bodyOf(a.path) });
    }
    return { iteration: it, previous, reviews };
  }

  private async runBarn(ctx: Ctx, node: NodeOf<"barn">, ins: ReturnType<Farm["resolveInputs"]>, revision?: { n: number; previous: string; note: string }): Promise<Outcome> {
    const store = this.o.store;
    const rev = revision?.n ?? 0;
    const pieces = ins.pieces;
    const flags = [...new Set(pieces.flatMap((p) => p.flags))];
    const missing = ins.missing.map((m) => m.label);
    if (pieces.length < node.config.min_inputs) {
      if (ctx.finishEarly && pieces.length === 0)
        return { kind: "failed", error: "Finished early before any farmer made a piece, so there is nothing to deliver. Raise the spending limit and start again." };
      return { kind: "failed", error: `Only ${pieces.length} of ${pieces.length + missing.length} pieces reached the lead, who needs at least ${node.config.min_inputs} to put it together. Missing: ${missing.join(", ")}.` };
    }
    const passThrough = ctx.plan.nodes[node.id]?.passThrough && pieces.length === 1 && !revision;
    if (passThrough) {
      // Appendix A: a one-input merge Barn with no piece files the input as the deliverable, with no agent run.
      const piece = pieces[0]!;
      const runId = store.createNodeRun({ jobId: ctx.id, nodeId: node.id, nodeType: "barn", attempt: store.attempts(ctx.id, node.id, 0, rev) + 1, revision: rev, agent: null, tier: null, waveStep: ctx.step });
      store.startNodeRun(runId);
      const body = await this.bodyOf(piece.artifact.path);
      const text = frontMatter({ tilth_job: ctx.id, task: ctx.task, farmhand: (piece.artifact.meta.farmhand as string | undefined) ?? "", revision: rev, date: localDate(this.o.now()) }) + body + "\n";
      const path = await this.writeArtifact(ctx.folder, this.fileName(node.id, 0, rev), text);
      store.finishNodeRun(runId, {
        status: "succeeded",
        meta: { passThrough: true },
        artifact: { nodeRunId: runId, port: "out", kind: "merge", path, sha256: sha256(text), meta: { words: wordCount(body), from: piece.artifact.path, farmhand: piece.artifact.meta.farmhand ?? null, flags, passThrough: true } },
      });
      return { kind: "ok" };
    }
    const hand = this.handFor(ctx, node.config.agent);
    if (!hand) return { kind: "failed", error: `The farmer file for "${node.config.agent}" is gone from Brain/Hands.` };
    const inputs = await this.toInputPieces(pieces);
    const defaultPiece =
      node.config.mode === "pick_or_blend"
        ? "Judge the attempts below for this task, say which won and why, and hand in the final deliverable: {{task}}"
        : "Merge the pieces below into one finished deliverable for this task: {{task}}";
    return this.runAgent(ctx, {
      nodeId: node.id,
      nodeType: "barn",
      iteration: 0,
      revision: rev,
      hand,
      tier: this.tierFor(node.config.model, hand),
      tools: this.toolsFor(node.config.tools ?? [], hand),
      timeoutMs: this.timeout(node.config.timeout_s),
      onFail: "halt",
      estimateHigh: ctx.plan.nodes[node.id]?.estimate.high ?? 0,
      // "Finish with what exists" goes to the Barn even at the cap; the owner chose it.
      allowOverBudget: ctx.finishEarly,
      buildPrompt: async (runId) =>
        assemblePrompt({
          hand,
          farmRules: ctx.farmRules,
          task: ctx.task,
          piece: node.config.piece ? `${node.config.piece}\n\nThe task: {{task}}` : defaultPiece,
          contract: contractFor("barn", node.config.mode),
          inputs,
          missing,
          ...(revision ? { revision } : {}),
          notesForYou: this.deliverNotes(ctx, runId, node.id, hand.id, true),
          today: localDate(this.o.now()),
        }),
      finalize: async (body, runId) => {
        const text = frontMatter({ tilth_job: ctx.id, task: ctx.task, farmhand: hand.id, revision: rev, date: localDate(this.o.now()), ...(flags.length ? { flags: flags.join(", ") } : {}) }) + body;
        const path = await this.writeArtifact(ctx.folder, this.fileName(node.id, 0, rev), text);
        return {
          artifact: { nodeRunId: runId, port: "out", kind: "merge", path, sha256: sha256(text), meta: { words: wordCount(body), farmhand: hand.id, flags, missing, from: pieces.map((p) => p.artifact.path) } },
        };
      },
    });
  }

  private async runHut(ctx: Ctx, node: NodeOf<"inspector_hut">, it: number, ins: ReturnType<Farm["resolveInputs"]>): Promise<Outcome> {
    const hand = this.handFor(ctx, node.config.agent);
    if (!hand) return { kind: "failed", error: `The farmer file for "${node.config.agent}" is gone from Brain/Hands.` };
    const main = ins.pieces.filter((p) => p.port === "in");
    const refs = ins.pieces.filter((p) => p.port === "refs");
    const inputs = [
      ...(await this.toInputPieces(main)).map((p) => ({ ...p, label: `The piece to review: ${p.label}` })),
      ...(await this.toInputPieces(refs)).map((p) => ({ ...p, label: `Reference: ${p.label}` })),
    ];
    const rubric = node.config.rubric.length ? `\n\nRubric:\n${node.config.rubric.map((r) => `- ${r}`).join("\n")}` : "";
    const piece = `Review the piece for ${node.config.angle ?? "quality"}.${rubric}`;
    return this.runAgent(ctx, {
      nodeId: node.id,
      nodeType: "inspector_hut",
      iteration: it,
      revision: 0,
      hand,
      tier: this.tierFor(node.config.model, hand),
      tools: this.toolsFor(node.config.tools, hand),
      timeoutMs: this.timeout(node.config.timeout_s),
      onFail: "halt",
      estimateHigh: ctx.plan.nodes[node.id]?.estimate.high ?? 0,
      buildPrompt: async (runId) =>
        assemblePrompt({
          hand,
          farmRules: ctx.farmRules,
          task: ctx.task,
          piece,
          contract: REVIEW_CONTRACT,
          inputs,
          // A checker sees the same Brain notes the job loaded, so it can check facts against them (live check, M3b).
          notes: await this.seedNotes(ctx),
          notesForYou: this.deliverNotes(ctx, runId, node.id, hand.id, false),
          team: this.team(ctx, hand.id),
          today: localDate(this.o.now()),
        }),
      finalize: async (body, runId) => {
        let review = parseReview(body);
        if (!review) review = await this.repairReview(ctx, node.id, it, hand, body);
        const meta: ReviewMeta = review ?? { score: null, verdict: "unknown", blocking: 0, issues: [] };
        const text = frontMatter({ tilth_job: ctx.id, node: node.id, farmhand: hand.id, iteration: it, angle: node.config.angle ?? "", score: meta.score ?? "unknown", verdict: meta.verdict }) + body;
        const path = await this.writeArtifact(ctx.folder, this.fileName(node.id, it, 0), text);
        return {
          artifact: { nodeRunId: runId, port: "out", kind: "review", path, sha256: sha256(text), meta: { words: wordCount(body), farmhand: hand.id, review: meta } },
          meta: { review: { score: meta.score, verdict: meta.verdict, blocking: meta.blocking, issues: meta.issues.slice(0, 3).map((i) => i.problem ?? "").filter(Boolean) } },
        };
      },
    });
  }

  /** One fast-tier repair call when a review has no parseable JSON (§8.6). */
  private async repairReview(ctx: Ctx, nodeId: string, it: number, hand: Farmhand, original: string): Promise<ReviewMeta | null> {
    const store = this.o.store;
    const repairId = `${nodeId}.repair`;
    const runId = store.createNodeRun({ jobId: ctx.id, nodeId: repairId, nodeType: "inspector_hut", iteration: it, attempt: store.attempts(ctx.id, repairId, it) + 1, agent: hand.id, tier: "fast", waveStep: ctx.step });
    store.startNodeRun(runId);
    let result: RunResult;
    const release = await this.sem.acquire();
    try {
      result = await this.o.runner.run(
        { runId, systemPrompt: REVIEW_CONTRACT, userPrompt: `${REPAIR_PROMPT}\n\n${fenced("Your review:", original)}`, modelTier: "fast", allowedTools: [], timeoutMs: 60_000, maxTurns: 1 },
        (e) => this.onRunEvent(ctx.id, e),
      );
    } catch (e) {
      result = { status: "error", text: "", usage: { inputTokens: 0, outputTokens: 0 }, toolCalls: [], errorDetail: (e as Error).message };
    } finally {
      release();
    }
    const review = result.status === "ok" ? parseReview(result.text) : null;
    store.finishNodeRun(runId, { status: review ? "succeeded" : "failed", usage: result.usage, error: review ? null : "repair gave no review JSON; verdict unknown" });
    return review;
  }

  private async runGauge(ctx: Ctx, node: NodeOf<"rain_gauge">, it: number, ins: ReturnType<Farm["resolveInputs"]>, runs: NodeRunView[]): Promise<Outcome> {
    const store = this.o.store;
    const input = ins.pieces.find((p) => p.port === "in")!;
    const reviews = ins.pieces.filter((p) => p.port === "review").map((p) => (p.artifact.meta.review as ReviewMeta | undefined) ?? { score: null, verdict: "unknown" as const, blocking: 0, issues: [] });
    const scores = reviews.map((r) => r.score);
    const verdict = !reviews.length ? "pass" : reviews.some((r) => r.verdict === "unknown") ? "unknown" : reviews.some((r) => r.verdict === "revise") ? "revise" : "pass";
    const vars: Record<string, unknown> = {
      // Several inspectors: the gauge reads the lowest score, the strictest verdict and all blocking issues.
      "review.score": scores.length && scores.every((s) => typeof s === "number") ? Math.min(...(scores as number[])) : scores.length ? null : null,
      "review.verdict": verdict,
      "review.blocking": reviews.reduce((a, r) => a + (r.blocking || 0), 0),
      "input.words": Number(input.artifact.meta.words ?? 0),
      "loop.iteration": it,
    };
    for (const [k, v] of Object.entries(input.artifact.meta)) if (["string", "number", "boolean"].includes(typeof v)) vars[`meta.${k}`] = v;
    const holds = this.o.gaugeOverride?.(node.id, it) ?? (verdict !== "unknown" && ruleHolds(node.config.condition, vars));
    const loop = ctx.plan.loops.find((l) => l.gauge === node.id);
    const askedBefore = runs.some((r) => r.nodeId === node.id && r.iteration === it && r.meta.askedUser === true);
    let outcome: "pass" | "retry" | "exhausted";
    let flags: string[] = [];
    if (holds) outcome = "pass";
    else if (loop && it < loop.maxIterations) outcome = "retry";
    else {
      outcome = "exhausted";
      const policy = node.config.on_exhausted;
      if (policy === "halt") {
        this.recordGauge(ctx, node.id, it, { outcome, vars }, "failed", "The quality gate was not met and the gauge is set to halt.");
        store.appendEvent(ctx.id, "loop.exhausted", { gauge: node.id, iteration: it, policy });
        return { kind: "failed", error: `The check "${node.label ?? node.id}" was still not happy after ${it + 1} tries and is set to stop the job.` };
      }
      if (policy === "ask_user" && !askedBefore) {
        this.recordGauge(ctx, node.id, it, { outcome: "ask_user", askedUser: true, vars }, "cancelled", "waiting for the owner");
        store.appendEvent(ctx.id, "loop.exhausted", { gauge: node.id, iteration: it, policy });
        return { kind: "paused", reason: "ask_user", error: `The check "${node.label ?? node.id}" is still not happy after ${it + 1} tries. Resume to accept the work as it is (it will carry a quality flag), or cancel.` };
      }
      flags = [QUALITY_FLAG];
      store.appendEvent(ctx.id, "loop.exhausted", { gauge: node.id, iteration: it, policy: "pass_with_flag" });
    }
    if (outcome === "retry") store.appendEvent(ctx.id, "loop.retry", { gauge: node.id, target: loop!.target, iteration: it + 1, max: loop!.maxIterations, score: vars["review.score"] });
    this.recordGauge(ctx, node.id, it, { outcome, flags, vars }, "succeeded");
    return { kind: "ok" };
  }

  private recordGauge(ctx: Ctx, nodeId: string, it: number, meta: Record<string, unknown>, status: "succeeded" | "failed" | "cancelled", error?: string): void {
    const store = this.o.store;
    const runId = store.createNodeRun({ jobId: ctx.id, nodeId, nodeType: "rain_gauge", iteration: it, attempt: store.attempts(ctx.id, nodeId, it) + 1, agent: null, tier: null, waveStep: ctx.step });
    store.finishNodeRun(runId, { status, meta, error: error ?? null });
  }

  /** Long Table (§7.5 step 3): each seat's farmhand reads the full board and revises their own piece, once per round. */
  private async runTable(ctx: Ctx, node: NodeOf<"long_table">, it: number, ins: ReturnType<Farm["resolveInputs"]>): Promise<Outcome> {
    const store = this.o.store;
    const steps = ctx.plan.tableSteps.filter((s) => s.table === node.id);
    const rounds = Math.max(1, ...steps.map((s) => s.round));
    const seats = (ctx.plan.inputs[node.id] ?? []).filter((i) => i.port === "in");
    for (let r = 1; r <= rounds; r++) {
      if (r > 1) {
        // Each round is a boundary: notes written in round r-1 reach round r.
        ctx.step = store.nextWaveStep(ctx.id);
        store.appendEvent(ctx.id, "wave.started", { wave: ctx.plan.nodes[node.id]?.wave ?? null, step: ctx.step, nodes: [node.id], round: r });
      }
      const outcomes = await Promise.all(
        steps
          .filter((s) => s.round === r)
          .map(async (s): Promise<Outcome> => {
            const stepId = `${node.id}.r${r}.${s.index}`;
            const runsNow = store.nodeRuns(ctx.id);
            if (this.finished(runsNow, stepId, it)) return { kind: "ok" };
            const arts = this.artifactsByRun(ctx);
            const seat = seats[s.index - 1];
            let own: ArtifactRow | null;
            if (r === 1) own = ins.pieces.find((p) => p.port === "in" && p.from === seat?.from)?.artifact ?? null;
            else {
              const prev = this.finished(runsNow, `${node.id}.r${r - 1}.${s.index}`, it);
              own = prev && prev.status === "succeeded" ? (arts.get(prev.id) ?? null) : null;
            }
            if (!own) {
              this.recordSkip(ctx, stepId, it, `skipped: seat ${s.index} has no piece to revise`);
              return { kind: "skipped", reason: "no piece" };
            }
            const hand = this.handFor(ctx, s.agent ?? undefined);
            if (!hand) return { kind: "failed", error: `The farmer file for "${s.agent}" is gone from Brain/Hands.` };
            const ownText = await this.bodyOf(own.path);
            return this.runAgent(ctx, {
              nodeId: stepId,
              nodeType: "long_table",
              iteration: it,
              revision: 0,
              hand,
              tier: node.config.model,
              tools: [],
              timeoutMs: this.timeout(node.config.timeout_s),
              onFail: "skip",
              estimateHigh: ctx.plan.nodes[node.id]?.estimate.high ?? 0,
              buildPrompt: async (runId) =>
                assemblePrompt({
                  hand,
                  farmRules: ctx.farmRules,
                  task: ctx.task,
                  piece: `Talk it over, round ${r} of ${rounds}. Read your teammates' work on the board, then revise your own piece (seat ${s.index}). The task: {{task}}`,
                  contract: contractFor("long_table"),
                  inputs: [{ author: hand.name, label: "Your piece", text: ownText }],
                  boardDigest: await this.boardDigest(ctx),
                  notesForYou: this.deliverNotes(ctx, runId, stepId, hand.id, false),
                  team: this.team(ctx, hand.id),
                  today: localDate(this.o.now()),
                }),
              finalize: async (body, runId) => {
                const text = frontMatter({ tilth_job: ctx.id, node: node.id, seat: s.index, round: r, farmhand: hand.id, iteration: it }) + body;
                const path = await this.writeArtifact(ctx.folder, this.fileName(`${node.id}.r${r}.${s.index}`, it, 0), text);
                return { artifact: { nodeRunId: runId, port: `out_${s.index}`, kind: "piece", path, sha256: sha256(text), meta: { words: wordCount(body), farmhand: hand.id, seat: s.index, round: r } } };
              },
            });
          }),
      );
      const stop = outcomes.find((o) => o.kind !== "ok" && o.kind !== "skipped");
      if (stop) return stop;
    }
    const runId = store.createNodeRun({ jobId: ctx.id, nodeId: node.id, nodeType: "long_table", iteration: it, attempt: store.attempts(ctx.id, node.id, it) + 1, agent: null, tier: null, waveStep: ctx.step });
    store.finishNodeRun(runId, { status: "succeeded", meta: { rounds, seats: seats.length } });
    return { kind: "ok" };
  }

  // -- one agent run, with the budget gate, retries and filing --

  private async runAgent(ctx: Ctx, spec: AgentSpec): Promise<Outcome> {
    const store = this.o.store;
    let tries = 0;
    for (;;) {
      const attempt = store.attempts(ctx.id, spec.nodeId, spec.iteration, spec.revision) + 1;
      if (attempt > MAX_ATTEMPTS) return this.giveUp(ctx, spec, `It failed ${MAX_ATTEMPTS} times; giving up.`);
      const release = await this.sem.acquire();
      let runId: string | null = null;
      try {
        if (this.cancelled.has(ctx.id)) return { kind: "cancelled" };
        // Budget gate (§8.7): never start a run that could take the job past its cap.
        const job = store.jobRow(ctx.id);
        if (job) ctx.budget = job.budget > 0 ? job.budget : ctx.budget;
        const committed = store.committedBuckets(ctx.id);
        const inFlight = [...ctx.reserved.values()].reduce((a, b) => a + b, 0);
        if (!spec.allowOverBudget && committed + inFlight + spec.estimateHigh > ctx.budget + 1e-9) {
          if (!ctx.capReported) {
            ctx.capReported = true;
            store.appendEvent(ctx.id, "budget.cap_reached", { node: spec.nodeId, spent: committed, inFlight, next: spec.estimateHigh, budget: ctx.budget });
          }
          return { kind: "blocked" };
        }
        runId = store.createNodeRun({
          jobId: ctx.id,
          nodeId: spec.nodeId,
          nodeType: spec.nodeType,
          iteration: spec.iteration,
          revision: spec.revision,
          attempt,
          agent: spec.hand.id,
          tier: spec.tier,
          waveStep: ctx.step,
        });
        ctx.reserved.set(runId, spec.estimateHigh);
        store.startNodeRun(runId);
        const prompt = await spec.buildPrompt(runId);
        tries++;
        const active = this.activeRuns.get(ctx.id) ?? new Set<string>();
        active.add(runId);
        this.activeRuns.set(ctx.id, active);
        let result: RunResult;
        try {
          result = await this.o.runner.run(
            {
              runId,
              systemPrompt: prompt.systemPrompt,
              userPrompt: prompt.userPrompt,
              modelTier: spec.tier,
              allowedTools: spec.tools,
              timeoutMs: spec.timeoutMs,
              maxTurns: DEFAULT_MAX_TURNS,
            },
            (e) => this.onRunEvent(ctx.id, e),
          );
        } catch (e) {
          result = { status: "error", text: "", usage: { inputTokens: 0, outputTokens: 0 }, toolCalls: [], errorDetail: (e as Error).message };
        } finally {
          active.delete(runId);
        }
        // The slot and the reservation are held until the run's real cost is
        // committed, so the next run's budget check sees it.
        const out = await this.settleRun(ctx, spec, runId, result, tries);
        if (out) return out;
      } finally {
        release();
        if (runId) ctx.reserved.delete(runId);
      }
      this.o.log(`${spec.nodeId} attempt ${attempt} for ${ctx.id} failed; retrying in ${this.o.retryDelayMs} ms`);
      await new Promise((r) => setTimeout(r, this.o.retryDelayMs));
      if (this.cancelled.has(ctx.id)) return { kind: "cancelled" };
    }
  }

  /** Files a finished run. Returns the outcome, or null when the run should be retried. */
  private async settleRun(ctx: Ctx, spec: AgentSpec, runId: string, result: RunResult, tries: number): Promise<Outcome | null> {
    const store = this.o.store;
    if (result.status === "ok" && result.text.trim()) {
      const { text, messages, dropped } = extractMessages(result.text.trim());
      const { artifact, meta } = await spec.finalize(text.trim() + "\n", runId);
      store.finishNodeRun(runId, { status: "succeeded", usage: result.usage, toolCalls: result.toolCalls, artifact, ...(meta ? { meta } : {}) });
      for (const m of messages) {
        store.addMessage({ jobId: ctx.id, from: spec.hand.id, to: m.to, body: m.body, fromNode: spec.nodeId, fromRun: runId, writtenWave: ctx.step });
      }
      if (dropped || messages.some((m) => m.cut)) {
        store.appendEvent(ctx.id, "message.dropped", { fromRun: runId, from: spec.hand.id, dropped, cut: messages.filter((m) => m.cut).length });
      }
      return { kind: "ok" };
    }

    const error = result.status === "ok" ? "The farmer handed in nothing." : result.errorDetail || result.status;
    const status = result.status === "cancelled" || this.cancelled.has(ctx.id) ? "cancelled" : "failed";
    store.finishNodeRun(runId, { status, usage: result.usage, toolCalls: result.toolCalls, error });
    if (status === "cancelled") return { kind: "cancelled" };
    if (result.status === "usage_limit") return { kind: "paused", reason: "usage_limit", error, resetsAt: result.resetsAt ?? null };
    if (spec.onFail === "skip" || tries >= 2) return this.giveUp(ctx, spec, error);
    this.o.log(`${spec.nodeId} failed (${error})`);
    return null;
  }

  private giveUp(ctx: Ctx, spec: AgentSpec, error: string): Outcome {
    if (spec.onFail === "halt") return { kind: "failed", error: `${this.labelOf(ctx, spec.nodeId)} failed: ${error}` };
    const reason = `skipped after failing: ${error}`;
    this.recordSkip(ctx, spec.nodeId, spec.iteration, reason, spec.revision);
    return { kind: "skipped", reason };
  }

  // -- messages (§8.4) --

  /** Whether `agent` still has a run ahead in this job, other than `except`. */
  private hasLaterRun(ctx: Ctx, runs: NodeRunView[], agent: string, except: string): boolean {
    for (const n of Object.values(ctx.plan.nodes)) {
      if (n.id === except || n.agent !== agent || n.runs === 0) continue;
      if (!this.isDone(ctx, runs, n.id)) return true;
    }
    for (const s of ctx.plan.tableSteps) {
      const id = `${s.table}.r${s.round}.${s.index}`;
      if (id === except || s.agent !== agent) continue;
      if (!this.finished(runs, id, this.iterOf(ctx, runs, s.table))) return true;
    }
    return false;
  }

  private downstream(ctx: Ctx, from: string, to: string): boolean {
    const start = from.replace(/\.r\d+\.\d+$/, "").replace(/\.repair$/, "");
    const seen = new Set<string>([start]);
    const stack = [start];
    while (stack.length) {
      const cur = stack.pop()!;
      if (cur === to) return true;
      for (const n of ctx.plan.successors[cur] ?? []) {
        if (seen.has(n)) continue;
        seen.add(n);
        stack.push(n);
      }
    }
    return false;
  }

  /**
   * Notes for a run that is about to start, marked delivered to it. Only notes
   * written in earlier waves count, so parallel runs never see each other's.
   */
  private deliverNotes(ctx: Ctx, runId: string, runNode: string, agent: string, isBarn: boolean): DeliveredNote[] {
    const store = this.o.store;
    const runs = store.nodeRuns(ctx.id);
    const out: DeliveredNote[] = [];
    const name = (id: string) => ctx.hands.get(id)?.name ?? id;
    for (const m of store.messages(ctx.id)) {
      if (m.writtenWave >= ctx.step || m.fromRun === runId) continue;
      if (m.to === "all") {
        if (m.from === agent) continue;
        out.push({ from: name(m.from), body: m.body, toAll: true });
        store.markDelivered(ctx.id, m.id, { runId, nodeId: runNode, wave: ctx.step, route: "all" });
      } else if (m.to === agent && m.from !== agent) {
        if (m.deliveredToRun && m.deliveredToNode !== runNode) continue;
        out.push({ from: name(m.from), body: m.body });
        if (m.deliveredToRun !== runId) store.markDelivered(ctx.id, m.id, { runId, nodeId: runNode, wave: ctx.step, route: "direct" });
      } else if (isBarn && m.to !== agent) {
        if (m.deliveredToRun && m.deliveredToNode !== runNode) continue;
        if (!m.deliveredToRun && (this.hasLaterRun(ctx, runs, m.to, runNode) || (m.fromNode && !this.downstream(ctx, m.fromNode, runNode)))) continue;
        out.push({ from: name(m.from), body: m.body, undeliveredFor: name(m.to) });
        if (m.deliveredToRun !== runId) store.markDelivered(ctx.id, m.id, { runId, nodeId: runNode, wave: ctx.step, route: "barn" });
      }
    }
    return out;
  }

  // -- board digest (§8.3, board: full) --

  private async boardDigest(ctx: Ctx): Promise<string> {
    const store = this.o.store;
    const runs = store.nodeRuns(ctx.id);
    const arts = this.artifactsByRun(ctx);
    const lines: string[] = ["Nodes:"];
    for (const id of Object.keys(ctx.plan.nodes)) {
      const r = [...runs].reverse().find((x) => x.nodeId === id && x.revision === 0);
      const review = r?.meta.review as { score?: number | null } | undefined;
      lines.push(`- ${this.labelOf(ctx, id)}: ${r?.status ?? "waiting"}${review?.score ? `, score ${review.score}` : ""}`);
    }
    const excerpts: { head: string; text: string }[] = [];
    for (const r of runs) {
      if (r.status !== "succeeded" || r.revision !== 0) continue;
      const a = arts.get(r.id);
      if (!a || a.kind === "seed") continue;
      const who = (a.meta.farmhand as string | undefined) ?? "";
      excerpts.push({ head: `${r.nodeId}${r.iteration ? ` (pass ${r.iteration + 1})` : ""}, by ${ctx.hands.get(who)?.name ?? who}`, text: firstWords(await this.bodyOf(a.path), 150) });
    }
    const msgs = store.messages(ctx.id).map((m) => `- ${m.from} → ${m.to}: ${m.body}`);
    const render = () => [...lines, "", "Work so far (first 150 words each):", ...excerpts.map((e) => `### ${e.head}\n${e.text}`), "", "Messages:", ...(msgs.length ? msgs : ["- none"])].join("\n");
    let out = render();
    // Over the cap: shorten the longest excerpts first.
    while (out.length > DIGEST_CHAR_CAP && excerpts.some((e) => e.text.length > 80)) {
      const longest = excerpts.reduce((a, b) => (b.text.length > a.text.length ? b : a));
      longest.text = `${longest.text.slice(0, Math.floor(longest.text.length * 0.7))} …`;
      out = render();
    }
    return out.slice(0, DIGEST_CHAR_CAP);
  }

  // -- revisions (§9.3) --

  /** Re-runs the node that produced the deliverable with the owner's note. */
  private async driveRevision(ctx: Ctx, n: number): Promise<"done" | "stopped"> {
    const store = this.o.store;
    const terminal = ctx.plan.terminals.find((t) => ctx.nodes.get(t)?.type === "barn");
    if (!terminal) return "done";
    const barn = ctx.nodes.get(terminal) as NodeOf<"barn">;
    if (store.succeededRun(ctx.id, barn.id, 0, n)) return "done";
    if (this.cancelled.has(ctx.id)) return this.stop(ctx, "cancelled");
    const note = store.revisions(ctx.id).find((r) => r.n === n)?.note ?? "";
    // The previous deliverable: the Barn's output for revision n-1 (or the job itself).
    const prevRun = n > 1 ? store.succeededRun(ctx.id, barn.id, 0, n - 1) : this.lastBarnRun(ctx, barn.id);
    const prevArt = prevRun ? store.artifactOfRun(prevRun.id) : null;
    const previous = prevArt ? await this.bodyOf(prevArt.path) : "";
    const revision = { n, previous, note };
    ctx.step = store.nextWaveStep(ctx.id);
    store.appendEvent(ctx.id, "wave.started", { wave: null, step: ctx.step, nodes: [barn.id], revision: n });
    let out: Outcome;
    const ins = this.resolveInputs(ctx, barn.id);
    if (ctx.plan.nodes[barn.id]?.passThrough && ins.pieces.length === 1 && ctx.nodes.get(ins.pieces[0]!.from)?.type === "plot") {
      // Solo: revise the Plot, then file its new piece through the Barn.
      const plot = ctx.nodes.get(ins.pieces[0]!.from) as NodeOf<"plot">;
      if (!store.succeededRun(ctx.id, plot.id, 0, n)) {
        out = await this.runPlot(ctx, plot, 0, this.resolveInputs(ctx, plot.id), revision);
        if (out.kind !== "ok") return this.revisionStopped(ctx, out);
      }
      const plotRun = store.succeededRun(ctx.id, plot.id, 0, n)!;
      const art = store.artifactOfRun(plotRun.id)!;
      const runId = store.createNodeRun({ jobId: ctx.id, nodeId: barn.id, nodeType: "barn", revision: n, attempt: store.attempts(ctx.id, barn.id, 0, n) + 1, agent: null, tier: null, waveStep: ctx.step });
      store.startNodeRun(runId);
      const body = await this.bodyOf(art.path);
      const text = frontMatter({ tilth_job: ctx.id, task: ctx.task, farmhand: plot.config.agent ?? "", revision: n, date: localDate(this.o.now()) }) + body + "\n";
      const path = await this.writeArtifact(ctx.folder, this.fileName(barn.id, 0, n), text);
      store.finishNodeRun(runId, {
        status: "succeeded",
        meta: { passThrough: true },
        artifact: { nodeRunId: runId, port: "out", kind: "merge", path, sha256: sha256(text), meta: { words: wordCount(body), from: art.path, farmhand: plot.config.agent ?? null, passThrough: true } },
      });
      return "done";
    }
    out = await this.runBarn(ctx, barn, ins, revision);
    if (out.kind !== "ok") return this.revisionStopped(ctx, out);
    return "done";
  }

  private lastBarnRun(ctx: Ctx, barnId: string): NodeRunView | null {
    return [...this.o.store.nodeRuns(ctx.id)].reverse().find((r) => r.nodeId === barnId && r.revision === 0 && r.status === "succeeded") ?? null;
  }

  private revisionStopped(ctx: Ctx, out: Outcome): Promise<"stopped"> {
    switch (out.kind) {
      case "paused":
        return this.stop(ctx, "paused", { pauseReason: out.reason, error: out.error ?? null, resetsAt: out.resetsAt ?? null });
      case "blocked":
        return this.stop(ctx, "paused", { pauseReason: "budget_cap", error: `A revision would go past this job's spending limit of ${formatTokens(ctx.budget)} tokens.` });
      case "cancelled":
        return this.stop(ctx, "cancelled");
      case "failed":
        return this.stop(ctx, "failed", { error: out.error });
      default:
        return this.stop(ctx, "failed", { error: out.kind === "skipped" ? out.reason : "The revision did not finish." });
    }
  }

  // -- events, files --

  private onRunEvent(jobId: string, e: RunEvent): void {
    if (e.type === "run.text") this.emitLive({ kind: "text", jobId, nodeRunId: e.runId, text: e.text });
    else if (e.type === "run.tool_call") this.o.store.appendEvent(jobId, "tool.call", { nodeRunId: e.runId, name: e.name }); // never the arguments
    else if (e.type === "run.tool_refused") this.o.store.appendEvent(jobId, "tool.refused", { nodeRunId: e.runId, name: e.name, reason: e.reason });
    else if (e.type === "run.usage") {
      try {
        this.o.store.updateRunUsage(e.runId, e.usage);
      } catch {
        /* run row gone (store closed) */
      }
    }
  }

  private emitLive(m: LiveMessage): void {
    for (const l of this.live) l(m);
  }

  /**
   * Files one artifact as `<name>.md` in the job folder. A file already there
   * that no artifact record claims was left by an interrupted run and is
   * replaced, so a restart never produces a duplicate deliverable.
   */
  private async writeArtifact(folder: string, base: string, text: string): Promise<string> {
    const rel = brainJoin(folder, `${base}.md`);
    if ((await this.o.brain.exists(rel)) && !this.o.store.isArtifactPath(rel)) return this.o.brain.replaceOwned(rel, text);
    return this.o.brain.writeNew(rel, text);
  }

  private async writeBoard(jobId: string): Promise<void> {
    const job = await this.job(jobId);
    if (!job) return;
    await this.o.brain.replaceOwned(brainJoin(job.folder, "_board.md"), renderBoard(job));
  }
}
