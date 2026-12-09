/**
 * The job board (design §8.3). Every state change is one transaction that
 * updates the row and appends an event; listeners hear about the event only
 * after the transaction commits, so the UI never sees a state the database
 * does not have.
 */
import { randomBytes } from "node:crypto";
import {
  bucketsFor,
  fullUsage,
  observedKey,
  summarisePlan,
  type ArtifactView,
  type ExecutionPlan,
  type JobDetail,
  type JobEvent,
  type JobEventType,
  type JobStatus,
  type JobSummary,
  type Layout,
  type LoadedNote,
  type MessageView,
  type ModelTier,
  type NodeRunStatus,
  type NodeRunView,
  type NodeType,
  type ObservedCosts,
  type PartialInfo,
  type PauseReason,
  type PlanSummary,
  type Range,
  type RevisionView,
  type TokenUsage,
  type ToolCallSummary,
  type UsageTotals,
} from "@tilth/shared";
import { migrate } from "./schema.ts";
import { openDb, tx, type Db } from "./sqlite.ts";

export type Listener = (e: JobEvent) => void;

export interface NewJob {
  id: string;
  task: string;
  agent: string;
  folder: string;
  layout: unknown;
  plan: unknown;
  blueprintId?: string | null;
  budget?: number;
}

export interface NewArtifact {
  nodeRunId: string;
  port: string;
  kind: ArtifactView["kind"];
  path: string;
  meta: Record<string, unknown>;
  sha256: string;
}

export interface NewNodeRun {
  jobId: string;
  nodeId: string;
  nodeType?: NodeType | null;
  iteration?: number;
  revision?: number;
  attempt: number;
  agent: string | null;
  tier: ModelTier | null;
  waveStep?: number | null;
  meta?: Record<string, unknown>;
}

export interface FinishRun {
  status: NodeRunStatus;
  /** Final usage. Left out, whatever progress was recorded stays (a killed run keeps its tokens). */
  usage?: TokenUsage;
  toolCalls?: ToolCallSummary[];
  error?: string | null;
  artifact?: NewArtifact;
  /** Merged into the run's meta. */
  meta?: Record<string, unknown>;
}

export interface JobRow {
  id: string;
  task: string;
  agent: string;
  folder: string;
  status: JobStatus;
  pauseReason: PauseReason | null;
  createdAt: string;
  layoutJson: string;
  planJson: string;
  blueprintId: string | null;
  budget: number;
  waveStep: number;
  finishEarly: boolean;
}

const now = () => new Date().toISOString();
export const newId = (prefix: string) => `${prefix}_${randomBytes(6).toString("hex")}`;
const TERMINAL: readonly JobStatus[] = ["done", "done_partial", "failed", "cancelled", "delivered"];

export class Store {
  readonly db: Db;
  private readonly listeners = new Set<Listener>();
  private pending: JobEvent[] = [];
  private depth = 0;

  constructor(path: string) {
    this.db = openDb(path);
    migrate(this.db);
  }

  close(): void {
    this.db.close();
  }

  subscribe(fn: Listener): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  /** A transaction whose events are published after commit. Nested calls join the outer one. */
  private change<T>(fn: () => T): T {
    if (this.depth > 0) return fn();
    this.depth++;
    let out: T;
    try {
      out = tx(this.db, fn);
    } catch (e) {
      this.pending = [];
      throw e;
    } finally {
      this.depth--;
    }
    const events = this.pending;
    this.pending = [];
    for (const e of events) for (const l of this.listeners) l(e);
    return out;
  }

  private event(jobId: string | null, type: JobEventType, data: Record<string, unknown>): JobEvent {
    const ts = now();
    const r = this.db.prepare("INSERT INTO events (job_id, ts, type, data_json) VALUES (?, ?, ?, ?)").run(jobId, ts, type, JSON.stringify(data));
    const e: JobEvent = { seq: Number(r.lastInsertRowid), jobId, ts, type, data };
    this.pending.push(e);
    return e;
  }

  /** Append one event on its own (tool calls, notes loaded, waves). */
  appendEvent(jobId: string, type: JobEventType, data: Record<string, unknown>): void {
    this.change(() => this.event(jobId, type, data));
  }

  // ---- jobs ----

  createJob(j: NewJob): void {
    this.change(() => {
      this.db
        .prepare(
          `INSERT INTO jobs (id, task, agent, layout_json, plan_json, status, folder, created_at, blueprint_id, budget_buckets)
           VALUES (?, ?, ?, ?, ?, 'planned', ?, ?, ?, ?)`,
        )
        .run(j.id, j.task, j.agent, JSON.stringify(j.layout), JSON.stringify(j.plan), j.folder, now(), j.blueprintId ?? null, j.budget ?? 0);
      this.event(j.id, "job.created", { task: j.task, agent: j.agent, folder: j.folder, blueprint: j.blueprintId ?? null, budget: j.budget ?? 0 });
    });
  }

  setJobStatus(
    jobId: string,
    status: JobStatus,
    extra: { pauseReason?: PauseReason | null; error?: string | null; resetsAt?: string | null } = {},
  ): void {
    this.change(() => {
      const terminal = TERMINAL.includes(status);
      this.db
        .prepare(
          `UPDATE jobs SET status = ?, pause_reason = ?, error = ?, resets_at = ?,
             started_at = COALESCE(started_at, CASE WHEN ? = 'running' THEN ? END),
             finished_at = CASE WHEN ? THEN ? ELSE NULL END
           WHERE id = ?`,
        )
        .run(status, extra.pauseReason ?? null, extra.error ?? null, extra.resetsAt ?? null, status, now(), terminal ? 1 : 0, now(), jobId);
      this.event(jobId, "job.status", { status, pauseReason: extra.pauseReason ?? null, error: extra.error ?? null, resetsAt: extra.resetsAt ?? null });
    });
  }

  jobStatus(jobId: string): JobStatus | null {
    const r = this.db.prepare("SELECT status FROM jobs WHERE id = ?").get(jobId);
    return r ? (r.status as JobStatus) : null;
  }

  setDeliverable(jobId: string, artifactId: string): void {
    this.db.prepare("UPDATE jobs SET deliverable_artifact_id = ? WHERE id = ?").run(artifactId, jobId);
  }

  setPartial(jobId: string, partial: PartialInfo | null): void {
    this.db.prepare("UPDATE jobs SET partial_json = ? WHERE id = ?").run(partial ? JSON.stringify(partial) : null, jobId);
  }

  setBudget(jobId: string, buckets: number): void {
    this.change(() => {
      this.db.prepare("UPDATE jobs SET budget_buckets = ? WHERE id = ?").run(buckets, jobId);
      this.event(jobId, "budget.raised", { budget: buckets });
    });
  }

  setFinishEarly(jobId: string): void {
    this.db.prepare("UPDATE jobs SET finish_early = 1 WHERE id = ?").run(jobId);
  }

  /** Advances the job's wave counter and returns the new step. */
  nextWaveStep(jobId: string): number {
    return this.change(() => {
      this.db.prepare("UPDATE jobs SET wave_step = wave_step + 1 WHERE id = ?").run(jobId);
      return Number(this.db.prepare("SELECT wave_step FROM jobs WHERE id = ?").get(jobId)!.wave_step);
    });
  }

  markAccepted(jobId: string, acceptedPath: string): void {
    this.change(() => {
      this.db.prepare("UPDATE jobs SET accepted_path = ? WHERE id = ?").run(acceptedPath, jobId);
      this.event(jobId, "job.accepted", { path: acceptedPath });
      this.setJobStatus(jobId, "done");
    });
  }

  addRevision(jobId: string, note: string): number {
    return this.change(() => {
      const r = this.db.prepare("SELECT COALESCE(MAX(n), 0) AS n FROM revisions WHERE job_id = ?").get(jobId)!;
      const n = Number(r.n) + 1;
      this.db.prepare("INSERT INTO revisions (job_id, n, note, created_at) VALUES (?, ?, ?, ?)").run(jobId, n, note, now());
      this.event(jobId, "job.revise", { n, note });
      return n;
    });
  }

  revisions(jobId: string): RevisionView[] {
    return this.db
      .prepare("SELECT n, note, created_at FROM revisions WHERE job_id = ? ORDER BY n")
      .all(jobId)
      .map((r) => ({ n: Number(r.n), note: String(r.note), createdAt: String(r.created_at) }));
  }

  /** Jobs that were mid-flight when the server stopped. */
  unfinishedJobs(): string[] {
    return this.db
      .prepare("SELECT id FROM jobs WHERE status IN ('planned', 'running') ORDER BY created_at")
      .all()
      .map((r) => String(r.id));
  }

  // ---- node runs ----

  createNodeRun(r: NewNodeRun): string {
    return this.change(() => {
      const id = newId("run");
      this.db
        .prepare(
          `INSERT INTO node_runs (id, job_id, node_id, node_type, iteration, revision, attempt, agent, model_tier, status, wave_step, meta_json)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?)`,
        )
        .run(id, r.jobId, r.nodeId, r.nodeType ?? null, r.iteration ?? 0, r.revision ?? 0, r.attempt, r.agent, r.tier, r.waveStep ?? null, JSON.stringify(r.meta ?? {}));
      this.event(r.jobId, "node.status", { nodeRunId: id, nodeId: r.nodeId, iteration: r.iteration ?? 0, revision: r.revision ?? 0, attempt: r.attempt, agent: r.agent, status: "pending" });
      return id;
    });
  }

  startNodeRun(id: string): void {
    this.change(() => {
      const r = this.nodeRunRow(id);
      this.db.prepare("UPDATE node_runs SET status = 'running', started_at = ? WHERE id = ?").run(now(), id);
      this.event(r.jobId, "node.status", { nodeRunId: id, nodeId: r.nodeId, iteration: r.iteration, revision: r.revision, attempt: r.attempt, agent: r.agent, status: "running" });
    });
  }

  /**
   * Records token usage of a run still in progress, so a run killed with the
   * server (or by a timeout) is still counted. No event: the final `usage`
   * event comes with the finish.
   */
  updateRunUsage(id: string, usage: TokenUsage): void {
    const r = this.nodeRunRow(id);
    const u = fullUsage(usage);
    const buckets = r.tier ? bucketsFor(u, r.tier) : 0;
    this.db
      .prepare("UPDATE node_runs SET input_tokens = ?, output_tokens = ?, cache_read_tokens = ?, cache_write_tokens = ?, buckets = ? WHERE id = ? AND status IN ('pending', 'running')")
      .run(u.inputTokens, u.outputTokens, u.cacheReadTokens, u.cacheWriteTokens, buckets, id);
  }

  /**
   * Finishes a node run. Usage, tool calls, the artifact row and the job's
   * spent total are written in the same transaction as the status.
   */
  finishNodeRun(id: string, f: FinishRun): string | null {
    return this.change(() => {
      const r = this.nodeRunRow(id);
      const calls = (f.toolCalls ?? []).map((c) => ({ name: c.name, outcome: c.outcome }));
      const meta = { ...r.meta, ...(f.meta ?? {}) };
      if (f.usage) {
        const usage = fullUsage(f.usage);
        const buckets = r.tier ? bucketsFor(usage, r.tier) : 0;
        this.db
          .prepare(`UPDATE node_runs SET input_tokens = ?, output_tokens = ?, cache_read_tokens = ?, cache_write_tokens = ?, buckets = ? WHERE id = ?`)
          .run(usage.inputTokens, usage.outputTokens, usage.cacheReadTokens, usage.cacheWriteTokens, buckets, id);
      }
      this.db
        .prepare(`UPDATE node_runs SET status = ?, tool_calls_json = ?, meta_json = ?, error = ?, finished_at = ? WHERE id = ?`)
        .run(f.status, JSON.stringify(calls), JSON.stringify(meta), f.error ?? null, now(), id);
      this.db.prepare("UPDATE jobs SET spent_buckets = (SELECT COALESCE(SUM(buckets), 0) FROM node_runs WHERE job_id = ?) WHERE id = ?").run(r.jobId, r.jobId);
      const final = this.db.prepare("SELECT input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, buckets FROM node_runs WHERE id = ?").get(id)!;
      if (r.agent && (f.usage || Number(final.buckets) > 0)) {
        this.event(r.jobId, "usage", {
          nodeRunId: id,
          nodeId: r.nodeId,
          inputTokens: Number(final.input_tokens),
          outputTokens: Number(final.output_tokens),
          cacheReadTokens: Number(final.cache_read_tokens),
          cacheWriteTokens: Number(final.cache_write_tokens),
          buckets: Number(final.buckets),
        });
      }
      let artifactId: string | null = null;
      if (f.artifact) {
        const a = f.artifact;
        artifactId = newId("art");
        this.db
          .prepare("INSERT INTO artifacts (id, job_id, node_run_id, port, kind, path, meta_json, sha256) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
          .run(artifactId, r.jobId, a.nodeRunId, a.port, a.kind, a.path, JSON.stringify(a.meta), a.sha256);
        this.event(r.jobId, "artifact.written", { artifactId, nodeRunId: id, nodeId: r.nodeId, kind: a.kind, path: a.path, words: a.meta.words ?? 0 });
        if (a.kind === "merge") this.setDeliverable(r.jobId, artifactId);
      }
      this.event(r.jobId, "node.status", {
        nodeRunId: id,
        nodeId: r.nodeId,
        iteration: r.iteration,
        revision: r.revision,
        attempt: r.attempt,
        agent: r.agent,
        status: f.status,
        error: f.error ?? null,
      });
      return artifactId;
    });
  }

  /** Marks every `running` or `pending` node run of a job as failed (interrupted), keeping recorded usage. Returns how many. */
  interruptRuns(jobId: string): number {
    return this.change(() => {
      const rows = this.db.prepare("SELECT id FROM node_runs WHERE job_id = ? AND status IN ('running', 'pending')").all(jobId);
      for (const row of rows) this.finishNodeRun(String(row.id), { status: "failed", error: "interrupted: the server stopped during this run" });
      return rows.length;
    });
  }

  private nodeRunRow(id: string) {
    const r = this.db.prepare("SELECT job_id, node_id, iteration, revision, attempt, agent, model_tier, meta_json FROM node_runs WHERE id = ?").get(id);
    if (!r) throw new Error(`No node run ${id}`);
    return {
      jobId: String(r.job_id),
      nodeId: String(r.node_id),
      iteration: Number(r.iteration),
      revision: Number(r.revision),
      attempt: Number(r.attempt),
      agent: (r.agent as string | null) ?? null,
      tier: (r.model_tier as ModelTier | null) ?? null,
      meta: JSON.parse(String(r.meta_json)) as Record<string, unknown>,
    };
  }

  nodeRuns(jobId: string): NodeRunView[] {
    return this.db
      .prepare("SELECT * FROM node_runs WHERE job_id = ? ORDER BY rowid")
      .all(jobId)
      .map((r) => {
        const usage = {
          inputTokens: Number(r.input_tokens),
          outputTokens: Number(r.output_tokens),
          cacheReadTokens: Number(r.cache_read_tokens),
          cacheWriteTokens: Number(r.cache_write_tokens),
          buckets: Number(r.buckets),
        };
        return {
          id: String(r.id),
          nodeId: String(r.node_id),
          nodeType: (r.node_type as NodeType | null) ?? null,
          iteration: Number(r.iteration),
          revision: Number(r.revision),
          attempt: Number(r.attempt),
          waveStep: r.wave_step === null || r.wave_step === undefined ? null : Number(r.wave_step),
          meta: JSON.parse(String(r.meta_json)) as Record<string, unknown>,
          agent: (r.agent as string | null) ?? null,
          modelTier: (r.model_tier as ModelTier | null) ?? null,
          status: String(r.status) as NodeRunStatus,
          usage,
          toolCalls: JSON.parse(String(r.tool_calls_json)) as NodeRunView["toolCalls"],
          error: (r.error as string | null) ?? null,
          startedAt: (r.started_at as string | null) ?? null,
          finishedAt: (r.finished_at as string | null) ?? null,
        };
      });
  }

  /** The finished (succeeded or skipped) run of a node in an iteration, if any. Finished nodes are never re-run. */
  finishedRun(jobId: string, nodeId: string, iteration: number, revision = 0): NodeRunView | null {
    return (
      this.nodeRuns(jobId).find(
        (r) => r.nodeId === nodeId && r.iteration === iteration && r.revision === revision && (r.status === "succeeded" || r.status === "skipped"),
      ) ?? null
    );
  }

  succeededRun(jobId: string, nodeId: string, iteration: number, revision = 0): NodeRunView | null {
    const r = this.finishedRun(jobId, nodeId, iteration, revision);
    return r?.status === "succeeded" ? r : null;
  }

  attempts(jobId: string, nodeId: string, iteration: number, revision = 0): number {
    const r = this.db.prepare("SELECT COUNT(*) AS c FROM node_runs WHERE job_id = ? AND node_id = ? AND iteration = ? AND revision = ?").get(jobId, nodeId, iteration, revision)!;
    return Number(r.c);
  }

  /** Buckets of finished runs of a job (in-flight runs are counted by the engine). */
  committedBuckets(jobId: string): number {
    const r = this.db.prepare("SELECT COALESCE(SUM(buckets), 0) AS b FROM node_runs WHERE job_id = ? AND status NOT IN ('pending', 'running')").get(jobId)!;
    return Number(r.b);
  }

  /** Completed agent runs by (node type, agent, tier), newest 50 each, for the estimator (§8.7). */
  observedCosts(): ObservedCosts {
    const out: ObservedCosts = {};
    const rows = this.db
      .prepare("SELECT node_type, agent, model_tier, buckets FROM node_runs WHERE status = 'succeeded' AND agent IS NOT NULL AND model_tier IS NOT NULL AND buckets > 0 ORDER BY rowid DESC")
      .all();
    for (const r of rows) {
      const k = observedKey(String(r.node_type ?? "plot"), String(r.agent), r.model_tier as ModelTier);
      const list = (out[k] ??= []);
      if (list.length < 50) list.push(Number(r.buckets));
    }
    return out;
  }

  // ---- artifacts ----

  artifacts(jobId: string): (ArtifactView & { meta: Record<string, unknown> })[] {
    return this.db
      .prepare(
        `SELECT a.*, n.node_id, n.iteration, n.revision FROM artifacts a JOIN node_runs n ON n.id = a.node_run_id
         WHERE a.job_id = ? ORDER BY a.rowid`,
      )
      .all(jobId)
      .map((r) => {
        const meta = JSON.parse(String(r.meta_json)) as Record<string, unknown>;
        return {
          id: String(r.id),
          nodeRunId: String(r.node_run_id),
          nodeId: String(r.node_id),
          iteration: Number(r.iteration),
          revision: Number(r.revision),
          port: String(r.port),
          kind: String(r.kind) as ArtifactView["kind"],
          path: String(r.path),
          words: Number(meta.words ?? 0),
          sha256: String(r.sha256),
          meta,
        };
      });
  }

  artifactOfRun(runId: string): (ArtifactView & { meta: Record<string, unknown> }) | null {
    const r = this.db.prepare("SELECT job_id FROM node_runs WHERE id = ?").get(runId);
    if (!r) return null;
    return this.artifacts(String(r.job_id)).find((a) => a.nodeRunId === runId) ?? null;
  }

  isArtifactPath(path: string): boolean {
    return !!this.db.prepare("SELECT 1 FROM artifacts WHERE path = ?").get(path);
  }

  // ---- messages (§8.4) ----

  addMessage(m: { jobId: string; from: string; to: string; body: string; fromNode: string; fromRun: string; writtenWave: number }): string {
    return this.change(() => {
      const id = newId("msg");
      this.db
        .prepare("INSERT INTO messages (id, job_id, from_agent, to_agent, body, written_wave, from_node, from_run, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)")
        .run(id, m.jobId, m.from, m.to, m.body, m.writtenWave, m.fromNode, m.fromRun, now());
      this.event(m.jobId, "message.written", { messageId: id, from: m.from, to: m.to, fromNode: m.fromNode, wave: m.writtenWave, body: m.body });
      return id;
    });
  }

  markDelivered(jobId: string, messageId: string, to: { runId: string; nodeId: string; wave: number; route: "direct" | "barn" | "all" }): void {
    this.change(() => {
      if (to.route === "all") {
        this.db.prepare("UPDATE messages SET delivered_wave = COALESCE(delivered_wave, ?), route = 'all' WHERE id = ?").run(to.wave, messageId);
      } else {
        this.db
          .prepare("UPDATE messages SET delivered_wave = ?, delivered_to_run = ?, delivered_to_node = ?, route = ? WHERE id = ?")
          .run(to.wave, to.runId, to.nodeId, to.route, messageId);
      }
      this.event(jobId, "message.delivered", { messageId, toRun: to.runId, toNode: to.nodeId, wave: to.wave, route: to.route });
    });
  }

  messages(jobId: string): (MessageView & { fromRun: string | null; deliveredToNode: string | null })[] {
    return this.db
      .prepare("SELECT * FROM messages WHERE job_id = ? ORDER BY rowid")
      .all(jobId)
      .map((r) => ({
        id: String(r.id),
        from: String(r.from_agent),
        to: String(r.to_agent),
        body: String(r.body),
        fromNode: (r.from_node as string | null) ?? null,
        fromRun: (r.from_run as string | null) ?? null,
        writtenWave: Number(r.written_wave),
        deliveredWave: r.delivered_wave === null ? null : Number(r.delivered_wave),
        deliveredToRun: (r.delivered_to_run as string | null) ?? null,
        deliveredToNode: (r.delivered_to_node as string | null) ?? null,
        route: (r.route as MessageView["route"]) ?? null,
      }));
  }

  // ---- reads for the API ----

  private usageOf(jobId: string): UsageTotals {
    const r = this.db
      .prepare(
        `SELECT COALESCE(SUM(input_tokens),0) i, COALESCE(SUM(output_tokens),0) o, COALESCE(SUM(cache_read_tokens),0) cr,
                COALESCE(SUM(cache_write_tokens),0) cw, COALESCE(SUM(buckets),0) b FROM node_runs WHERE job_id = ?`,
      )
      .get(jobId)!;
    return { inputTokens: Number(r.i), outputTokens: Number(r.o), cacheReadTokens: Number(r.cr), cacheWriteTokens: Number(r.cw), buckets: Number(r.b) };
  }

  private planOf(r: Record<string, unknown>): ExecutionPlan | null {
    try {
      const p = JSON.parse(String(r.plan_json)) as Partial<ExecutionPlan>;
      return p && p.nodes && p.estimate ? (p as ExecutionPlan) : null;
    } catch {
      return null;
    }
  }

  private summary(r: Record<string, unknown>): JobSummary {
    const id = String(r.id);
    const rev = this.db.prepare("SELECT COUNT(*) AS c FROM revisions WHERE job_id = ?").get(id)!;
    const plan = this.planOf(r);
    let name: string | null = null;
    try {
      name = (JSON.parse(String(r.layout_json)) as { name?: string }).name ?? null;
    } catch {
      /* unreadable layout */
    }
    return {
      id,
      task: String(r.task),
      agent: String(r.agent),
      blueprintId: (r.blueprint_id as string | null) ?? null,
      blueprintName: name,
      status: String(r.status) as JobStatus,
      pauseReason: (r.pause_reason as PauseReason | null) ?? null,
      folder: String(r.folder),
      createdAt: String(r.created_at),
      finishedAt: (r.finished_at as string | null) ?? null,
      usage: this.usageOf(id),
      revisions: Number(rev.c),
      budget: Number(r.budget_buckets ?? 0),
      estimate: (plan?.estimate as Range | undefined) ?? null,
    };
  }

  listJobs(limit = 50): JobSummary[] {
    return this.db.prepare("SELECT * FROM jobs ORDER BY created_at DESC LIMIT ?").all(limit).map((r) => this.summary(r));
  }

  /** Everything but the deliverable's text, which lives in the Brain. */
  jobDetail(jobId: string): (Omit<JobDetail, "deliverable"> & { deliverableArtifactId: string | null }) | null {
    const r = this.db.prepare("SELECT * FROM jobs WHERE id = ?").get(jobId);
    if (!r) return null;
    const artifacts = this.artifacts(jobId);
    const seed = artifacts.find((a) => a.kind === "seed");
    const plan = this.planOf(r);
    let layout: Layout | null = null;
    try {
      layout = JSON.parse(String(r.layout_json)) as Layout;
    } catch {
      /* unreadable */
    }
    let summary: PlanSummary | null;
    try {
      summary = plan ? summarisePlan(plan) : null;
    } catch {
      summary = null;
    }
    return {
      ...this.summary(r),
      layout,
      plan: summary,
      messages: this.messages(jobId).map(({ fromRun: _f, deliveredToNode: _d, ...m }) => m),
      partial: r.partial_json ? (JSON.parse(String(r.partial_json)) as PartialInfo) : null,
      error: (r.error as string | null) ?? null,
      resetsAt: (r.resets_at as string | null) ?? null,
      nodeRuns: this.nodeRuns(jobId),
      artifacts: artifacts.map(({ meta: _m, ...a }) => a),
      loadedNotes: (seed?.meta.notes as LoadedNote[] | undefined) ?? [],
      revisionNotes: this.revisions(jobId),
      acceptedPath: (r.accepted_path as string | null) ?? null,
      deliverableArtifactId: (r.deliverable_artifact_id as string | null) ?? null,
    };
  }

  jobRow(jobId: string): JobRow | null {
    const r = this.db.prepare("SELECT * FROM jobs WHERE id = ?").get(jobId);
    if (!r) return null;
    return {
      id: String(r.id),
      task: String(r.task),
      agent: String(r.agent),
      folder: String(r.folder),
      status: String(r.status) as JobStatus,
      pauseReason: (r.pause_reason as PauseReason | null) ?? null,
      createdAt: String(r.created_at),
      layoutJson: String(r.layout_json),
      planJson: String(r.plan_json),
      blueprintId: (r.blueprint_id as string | null) ?? null,
      budget: Number(r.budget_buckets ?? 0),
      waveStep: Number(r.wave_step ?? 0),
      finishEarly: Number(r.finish_early ?? 0) === 1,
    };
  }

  eventsSince(seq: number, limit = 1000, jobId?: string): JobEvent[] {
    const rows = jobId
      ? this.db.prepare("SELECT * FROM events WHERE seq > ? AND job_id = ? ORDER BY seq LIMIT ?").all(seq, jobId, limit)
      : this.db.prepare("SELECT * FROM events WHERE seq > ? ORDER BY seq LIMIT ?").all(seq, limit);
    return rows.map((r) => ({
      seq: Number(r.seq),
      jobId: (r.job_id as string | null) ?? null,
      ts: String(r.ts),
      type: String(r.type) as JobEventType,
      data: JSON.parse(String(r.data_json)) as Record<string, unknown>,
    }));
  }

  lastSeq(): number {
    const r = this.db.prepare("SELECT COALESCE(MAX(seq), 0) AS s FROM events").get()!;
    return Number(r.s);
  }
}
