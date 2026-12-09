/**
 * SQLite through Node's built-in `node:sqlite` (Node 22.12+).
 *
 * Design §6.2 names better-sqlite3. The built-in module has the same
 * synchronous API shape, ships FTS5, and needs no native build, which matters
 * on Windows where a compiler toolchain is often missing. The rest of the
 * server only sees the small `Db` surface below, so swapping back is one file.
 */
import { createRequire } from "node:module";

type Param = null | number | bigint | string | Uint8Array;

export interface Statement {
  run(...params: Param[]): { changes: number | bigint; lastInsertRowid: number | bigint };
  get(...params: Param[]): Record<string, unknown> | undefined;
  all(...params: Param[]): Record<string, unknown>[];
}

export interface Db {
  exec(sql: string): void;
  prepare(sql: string): Statement;
  close(): void;
}

interface SqliteModule {
  DatabaseSync: new (path: string) => Db;
}

let mod: SqliteModule | null = null;

function load(): SqliteModule {
  if (mod) return mod;
  // node:sqlite prints an ExperimentalWarning once on load; it is expected and harmless here.
  const original = process.emitWarning;
  process.emitWarning = ((warning: string | Error, ...rest: unknown[]) => {
    const text = typeof warning === "string" ? warning : warning.message;
    if (/SQLite is an experimental feature/i.test(text)) return;
    return (original as (...a: unknown[]) => void).call(process, warning, ...rest);
  }) as typeof process.emitWarning;
  try {
    mod = createRequire(import.meta.url)("node:sqlite") as SqliteModule;
  } finally {
    process.emitWarning = original;
  }
  return mod;
}

export function openDb(path: string): Db {
  const db = new (load().DatabaseSync)(path);
  if (path !== ":memory:") db.exec("PRAGMA journal_mode = WAL");
  db.exec("PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;");
  return db;
}

/** Runs fn in a transaction; rolls back if it throws. Not re-entrant. */
export function tx<T>(db: Db, fn: () => T): T {
  db.exec("BEGIN IMMEDIATE");
  try {
    const out = fn();
    db.exec("COMMIT");
    return out;
  } catch (e) {
    db.exec("ROLLBACK");
    throw e;
  }
}
