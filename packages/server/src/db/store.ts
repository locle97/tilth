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
  type ArtifactView,
  type JobDetail,
  type JobEvent,
  type JobEventType,
  type JobStatus,
  type JobSummary,
  type LoadedNote,
  type ModelTier,
  type NodeRunStatus,
  type NodeRunView,
  type PauseReason,
  type RevisionView,
  type SoloNodeId,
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
}

export interface NewArtifact {
  nodeRunId: string;
  port: string;
  kind: ArtifactView["kind"];
  path: string;
  meta: Record<string, unknown>;
  sha256: string;
}

export interface FinishRun {
  status: NodeRunStatus;
  usage?: TokenUsage;
  toolCalls?: ToolCallSummary[];
  error?: string | null;
  artifact?: NewArtifact;
}

const now = () => new Date().toISOString();
export const newId = (prefix: string) => `${prefix}_${randomBytes(6).toString("hex")}`;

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

  /** Append one event on its own (tool calls, notes loaded). */
  appendEvent(jobId: string, type: JobEventType, data: Record<string, unknown>): void {
    this.change(() => this.event(jobId, type, data));
  }

  // ---- jobs ----

  createJob(j: NewJob): void {
    this.change(() => {
      this.db
        .prepare(
          `INSERT INTO jobs (id, task, agent, layout_json, plan_json, status, folder, created_at)
           VALUES (?, ?, ?, ?, ?, 'planned', ?, ?)`,
        )
        .run(j.id, j.task, j.agent, JSON.stringify(j.layout), JSON.stringify(j.plan), j.folder, now());
      this.event(j.id, "job.created", { task: j.task, agent: j.agent, folder: j.folder });
    });
  }

  setJobStatus(
    jobId: string,
    status: JobStatus,
    extra: { pauseReason?: PauseReason | null; error?: string | null; resetsAt?: string | null } = {},
  ): void {
    this.change(() => {
      const terminal = status === "done" || status === "failed" || status === "cancelled" || status === "delivered";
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

  createNodeRun(r: { jobId: string; nodeId: SoloNodeId; iteration: number; attempt: number; agent: string | null; tier: ModelTier | null }): string {
    return this.change(() => {
      const id = newId("run");
      this.db
        .prepare(
          `INSERT INTO node_runs (id, job_id, node_id, iteration, attempt, agent, model_tier, status)
           VALUES (?, ?, ?, ?, ?, ?, ?, 'pending')`,
        )
        .run(id, r.jobId, r.nodeId, r.iteration, r.attempt, r.agent, r.tier);
      this.event(r.jobId, "node.status", { nodeRunId: id, nodeId: r.nodeId, iteration: r.iteration, attempt: r.attempt, status: "pending" });
      return id;
    });
  }

  startNodeRun(id: string): void {
    this.change(() => {
      const r = this.nodeRunRow(id);
      this.db.prepare("UPDATE node_runs SET status = 'running', started_at = ? WHERE id = ?").run(now(), id);
      this.event(r.jobId, "node.status", { nodeRunId: id, nodeId: r.nodeId, iteration: r.iteration, attempt: r.attempt, status: "running" });
    });
  }

  /**
   * Finishes a node run. Usage, tool calls, the artifact row and the job's
   * spent total are written in the same transaction as the status.
   */
  finishNodeRun(id: string, f: FinishRun): string | null {
    return this.change(() => {
      const r = this.nodeRunRow(id);
      const usage = fullUsage(f.usage ?? { inputTokens: 0, outputTokens: 0 });
      const buckets = r.tier ? bucketsFor(usage, r.tier) : 0;
      const calls = (f.toolCalls ?? []).map((c) => ({ name: c.name, outcome: c.outcome }));
      this.db
        .prepare(
          `UPDATE node_runs SET status = ?, input_tokens = ?, output_tokens = ?, cache_read_tokens = ?, cache_write_tokens = ?,
             buckets = ?, tool_calls_json = ?, error = ?, finished_at = ? WHERE id = ?`,
        )
        .run(f.status, usage.inputTokens, usage.outputTokens, usage.cacheReadTokens, usage.cacheWriteTokens, buckets, JSON.stringify(calls), f.error ?? null, now(), id);
      if (buckets > 0) this.db.prepare("UPDATE jobs SET spent_buckets = spent_buckets + ? WHERE id = ?").run(buckets, r.jobId);
      if (f.usage) this.event(r.jobId, "usage", { nodeRunId: id, nodeId: r.nodeId, ...usage, buckets });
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
        attempt: r.attempt,
        status: f.status,
        error: f.error ?? null,
      });
      return artifactId;
    });
  }

  /** Marks every `running` or `pending` node run of a job as failed (interrupted). Returns how many. */
  interruptRuns(jobId: string): number {
    return this.change(() => {
      const rows = this.db.prepare("SELECT id FROM node_runs WHERE job_id = ? AND status IN ('running', 'pending')").all(jobId);
      for (const row of rows) this.finishNodeRun(String(row.id), { status: "failed", error: "interrupted: the server stopped during this run" });
      return rows.length;
    });
  }

  private nodeRunRow(id: string) {
    const r = this.db.prepare("SELECT job_id, node_id, iteration, attempt, model_tier FROM node_runs WHERE id = ?").get(id);
    if (!r) throw new Error(`No node run ${id}`);
    return {
      jobId: String(r.job_id),
      nodeId: String(r.node_id) as SoloNodeId,
      iteration: Number(r.iteration),
      attempt: Number(r.attempt),
      tier: (r.model_tier as ModelTier | null) ?? null,
    };
  }

  nodeRuns(jobId: string): NodeRunView[] {
    return this.db
      .prepare("SELECT * FROM node_runs WHERE job_id = ? ORDER BY iteration, CASE node_id WHEN 'seed' THEN 0 WHEN 'plot' THEN 1 ELSE 2 END, attempt")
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
          nodeId: String(r.node_id) as SoloNodeId,
          iteration: Number(r.iteration),
          attempt: Number(r.attempt),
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

  /** The succeeded run of a node in an iteration, if any. Finished nodes are never re-run. */
  succeededRun(jobId: string, nodeId: SoloNodeId, iteration: number): NodeRunView | null {
    return this.nodeRuns(jobId).find((r) => r.nodeId === nodeId && r.iteration === iteration && r.status === "succeeded") ?? null;
  }

  attempts(jobId: string, nodeId: SoloNodeId, iteration: number): number {
    const r = this.db.prepare("SELECT COUNT(*) AS c FROM node_runs WHERE job_id = ? AND node_id = ? AND iteration = ?").get(jobId, nodeId, iteration)!;
    return Number(r.c);
  }

  // ---- artifacts ----

  artifacts(jobId: string): (ArtifactView & { meta: Record<string, unknown> })[] {
    return this.db
      .prepare(
        `SELECT a.*, n.node_id, n.iteration FROM artifacts a JOIN node_runs n ON n.id = a.node_run_id
         WHERE a.job_id = ? ORDER BY n.iteration, CASE n.node_id WHEN 'seed' THEN 0 WHEN 'plot' THEN 1 ELSE 2 END`,
      )
      .all(jobId)
      .map((r) => {
        const meta = JSON.parse(String(r.meta_json)) as Record<string, unknown>;
        return {
          id: String(r.id),
          nodeRunId: String(r.node_run_id),
          nodeId: String(r.node_id) as SoloNodeId,
          iteration: Number(r.iteration),
          kind: String(r.kind) as ArtifactView["kind"],
          path: String(r.path),
          words: Number(meta.words ?? 0),
          sha256: String(r.sha256),
          meta,
        };
      });
  }

  isArtifactPath(path: string): boolean {
    return !!this.db.prepare("SELECT 1 FROM artifacts WHERE path = ?").get(path);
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

  private summary(r: Record<string, unknown>): JobSummary {
    const id = String(r.id);
    const rev = this.db.prepare("SELECT COUNT(*) AS c FROM revisions WHERE job_id = ?").get(id)!;
    return {
      id,
      task: String(r.task),
      agent: String(r.agent),
      status: String(r.status) as JobStatus,
      pauseReason: (r.pause_reason as PauseReason | null) ?? null,
      folder: String(r.folder),
      createdAt: String(r.created_at),
      finishedAt: (r.finished_at as string | null) ?? null,
      usage: this.usageOf(id),
      revisions: Number(rev.c),
    };
  }

  listJobs(limit = 50): JobSummary[] {
    return this.db.prepare("SELECT * FROM jobs ORDER BY created_at DESC LIMIT ?").all(limit).map((r) => this.summary(r));
  }

  /** Everything but the deliverable's text, which lives in the Brain. */
  jobDetail(jobId: string): Omit<JobDetail, "deliverable"> & { deliverableArtifactId: string | null } | null {
    const r = this.db.prepare("SELECT * FROM jobs WHERE id = ?").get(jobId);
    if (!r) return null;
    const artifacts = this.artifacts(jobId);
    const seed = artifacts.find((a) => a.kind === "seed");
    return {
      ...this.summary(r),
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

  jobRow(jobId: string): { id: string; task: string; agent: string; folder: string; status: JobStatus; createdAt: string } | null {
    const r = this.db.prepare("SELECT id, task, agent, folder, status, created_at FROM jobs WHERE id = ?").get(jobId);
    if (!r) return null;
    return { id: String(r.id), task: String(r.task), agent: String(r.agent), folder: String(r.folder), status: String(r.status) as JobStatus, createdAt: String(r.created_at) };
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
