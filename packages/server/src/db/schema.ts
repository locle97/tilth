/**
 * Job board schema (design §8.3), applied as numbered migrations tracked in
 * `PRAGMA user_version`. Never edit a shipped migration; add a new one.
 *
 * M1 additions to §8.3: jobs.agent/folder/error/resets_at/deliverable_artifact_id/
 * accepted_path; node_runs cache token columns, buckets and tool calls; the
 * revisions and brain index tables.
 */
import type { Db } from "./sqlite.ts";

export const MIGRATIONS: string[] = [
  // 1: M1 job board
  `
  CREATE TABLE jobs (
    id TEXT PRIMARY KEY,
    task TEXT NOT NULL,
    agent TEXT NOT NULL,
    layout_json TEXT NOT NULL,
    plan_json TEXT NOT NULL,
    status TEXT NOT NULL,
    pause_reason TEXT,
    folder TEXT NOT NULL,
    budget_buckets REAL NOT NULL DEFAULT 0,
    spent_buckets REAL NOT NULL DEFAULT 0,
    chore_id TEXT,
    error TEXT,
    resets_at TEXT,
    deliverable_artifact_id TEXT,
    accepted_path TEXT,
    created_at TEXT NOT NULL, started_at TEXT, finished_at TEXT
  );

  CREATE TABLE node_runs (
    id TEXT PRIMARY KEY,
    job_id TEXT NOT NULL REFERENCES jobs(id),
    node_id TEXT NOT NULL,
    iteration INTEGER NOT NULL DEFAULT 0,
    agent TEXT, model_tier TEXT, status TEXT NOT NULL,
    attempt INTEGER NOT NULL DEFAULT 1,
    input_tokens INTEGER NOT NULL DEFAULT 0,
    output_tokens INTEGER NOT NULL DEFAULT 0,
    cache_read_tokens INTEGER NOT NULL DEFAULT 0,
    cache_write_tokens INTEGER NOT NULL DEFAULT 0,
    buckets REAL NOT NULL DEFAULT 0,
    tool_calls_json TEXT NOT NULL DEFAULT '[]',
    error TEXT, started_at TEXT, finished_at TEXT,
    UNIQUE (job_id, node_id, iteration, attempt)
  );
  CREATE INDEX node_runs_job ON node_runs(job_id);

  CREATE TABLE artifacts (
    id TEXT PRIMARY KEY,
    job_id TEXT NOT NULL REFERENCES jobs(id),
    node_run_id TEXT NOT NULL REFERENCES node_runs(id),
    port TEXT NOT NULL, kind TEXT NOT NULL,
    path TEXT NOT NULL UNIQUE,
    meta_json TEXT NOT NULL,
    sha256 TEXT NOT NULL
  );
  CREATE INDEX artifacts_job ON artifacts(job_id);

  CREATE TABLE messages (
    id TEXT PRIMARY KEY, job_id TEXT NOT NULL,
    from_agent TEXT NOT NULL, to_agent TEXT NOT NULL,
    body TEXT NOT NULL, written_wave INTEGER NOT NULL,
    delivered_wave INTEGER, delivered_to_run TEXT
  );

  CREATE TABLE approvals (
    id TEXT PRIMARY KEY, job_id TEXT NOT NULL, node_id TEXT NOT NULL,
    payload_json TEXT NOT NULL, payload_sha256 TEXT NOT NULL,
    status TEXT NOT NULL,
    edited_by_user INTEGER NOT NULL DEFAULT 0,
    requested_at TEXT, decided_at TEXT
  );

  CREATE TABLE revisions (
    job_id TEXT NOT NULL REFERENCES jobs(id),
    n INTEGER NOT NULL,
    note TEXT NOT NULL,
    created_at TEXT NOT NULL,
    PRIMARY KEY (job_id, n)
  );

  CREATE TABLE events (
    seq INTEGER PRIMARY KEY AUTOINCREMENT,
    job_id TEXT, ts TEXT NOT NULL, type TEXT NOT NULL, data_json TEXT NOT NULL
  );
  CREATE INDEX events_job ON events(job_id, seq);

  CREATE VIRTUAL TABLE brain_fts USING fts5(path UNINDEXED, title, body, tokenize = 'porter unicode61');
  CREATE TABLE brain_files (path TEXT PRIMARY KEY, mtime_ms REAL NOT NULL, size INTEGER NOT NULL);
  `,
];

export function migrate(db: Db): number {
  const row = db.prepare("PRAGMA user_version").get() as { user_version: number };
  let v = Number(row.user_version);
  while (v < MIGRATIONS.length) {
    db.exec("BEGIN");
    try {
      db.exec(MIGRATIONS[v]!);
      db.exec(`PRAGMA user_version = ${v + 1}`);
      db.exec("COMMIT");
    } catch (e) {
      db.exec("ROLLBACK");
      throw e;
    }
    v++;
  }
  return v;
}
