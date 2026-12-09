/**
 * Job board schema (design §8.3), applied as numbered migrations tracked in
 * `PRAGMA user_version`. Never edit a shipped migration; add a new one.
 *
 * M1 additions to §8.3: jobs.agent/folder/error/resets_at/deliverable_artifact_id/
 * accepted_path; node_runs cache token columns, buckets and tool calls; the
 * revisions and brain index tables. M2 (migration 2): node_runs revision, type,
 * wave step and meta; jobs blueprint, wave counter, partial result and the
 * finish-early switch; message routing columns.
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
  // 2: M2 wave engine. node_runs gains revision (M1 stored the revision in
  // `iteration`; loops now need `iteration` for themselves), node type, wave
  // step and a meta blob; the unique key changes, so the table is rebuilt.
  `
  CREATE TABLE node_runs_v2 (
    id TEXT PRIMARY KEY,
    job_id TEXT NOT NULL REFERENCES jobs(id),
    node_id TEXT NOT NULL,
    node_type TEXT,
    iteration INTEGER NOT NULL DEFAULT 0,
    revision INTEGER NOT NULL DEFAULT 0,
    agent TEXT, model_tier TEXT, status TEXT NOT NULL,
    attempt INTEGER NOT NULL DEFAULT 1,
    wave_step INTEGER,
    input_tokens INTEGER NOT NULL DEFAULT 0,
    output_tokens INTEGER NOT NULL DEFAULT 0,
    cache_read_tokens INTEGER NOT NULL DEFAULT 0,
    cache_write_tokens INTEGER NOT NULL DEFAULT 0,
    buckets REAL NOT NULL DEFAULT 0,
    tool_calls_json TEXT NOT NULL DEFAULT '[]',
    meta_json TEXT NOT NULL DEFAULT '{}',
    error TEXT, started_at TEXT, finished_at TEXT,
    UNIQUE (job_id, node_id, revision, iteration, attempt)
  );
  INSERT INTO node_runs_v2 (id, job_id, node_id, node_type, iteration, revision, agent, model_tier, status, attempt,
      input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, buckets, tool_calls_json, error, started_at, finished_at)
    SELECT id, job_id, node_id,
      CASE node_id WHEN 'seed' THEN 'seed_shed' WHEN 'plot' THEN 'plot' WHEN 'barn' THEN 'barn' END,
      0, iteration, agent, model_tier, status, attempt,
      input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, buckets, tool_calls_json, error, started_at, finished_at
    FROM node_runs ORDER BY rowid;
  DROP TABLE node_runs;
  ALTER TABLE node_runs_v2 RENAME TO node_runs;
  CREATE INDEX node_runs_job ON node_runs(job_id);

  ALTER TABLE jobs ADD COLUMN blueprint_id TEXT;
  ALTER TABLE jobs ADD COLUMN wave_step INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE jobs ADD COLUMN partial_json TEXT;
  ALTER TABLE jobs ADD COLUMN finish_early INTEGER NOT NULL DEFAULT 0;

  ALTER TABLE messages ADD COLUMN from_node TEXT;
  ALTER TABLE messages ADD COLUMN from_run TEXT;
  ALTER TABLE messages ADD COLUMN delivered_to_node TEXT;
  ALTER TABLE messages ADD COLUMN route TEXT;
  ALTER TABLE messages ADD COLUMN created_at TEXT;
  CREATE INDEX messages_job ON messages(job_id);
  `,
];

export function migrate(db: Db): number {
  const row = db.prepare("PRAGMA user_version").get() as { user_version: number };
  let v = Number(row.user_version);
  if (v >= MIGRATIONS.length) return v;
  // Table rebuilds need foreign keys off; the pragma cannot change inside a transaction.
  db.exec("PRAGMA foreign_keys = OFF");
  try {
    while (v < MIGRATIONS.length) {
      db.exec("BEGIN");
      try {
        db.exec(MIGRATIONS[v]!);
        const broken = db.prepare("PRAGMA foreign_key_check").all();
        if (broken.length) throw new Error(`Migration ${v + 1} broke ${broken.length} foreign key(s)`);
        db.exec(`PRAGMA user_version = ${v + 1}`);
        db.exec("COMMIT");
      } catch (e) {
        db.exec("ROLLBACK");
        throw e;
      }
      v++;
    }
  } finally {
    db.exec("PRAGMA foreign_keys = ON");
  }
  return v;
}
