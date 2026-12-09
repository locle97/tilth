import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { MIGRATIONS, migrate } from "../src/db/schema.ts";
import { openDb } from "../src/db/sqlite.ts";
import { Store } from "../src/db/store.ts";
import { tempDir } from "./farm-helpers.ts";

describe("migration 2 (M1 → M2 job board)", () => {
  it("keeps M1 jobs readable and moves their revision number out of `iteration`", () => {
    const path = join(tempDir(), "tilth.db");
    const db = openDb(path);
    db.exec("BEGIN");
    db.exec(MIGRATIONS[0]!);
    db.exec("PRAGMA user_version = 1");
    db.exec("COMMIT");
    db.prepare(`INSERT INTO jobs (id, task, agent, layout_json, plan_json, status, folder, created_at) VALUES ('job_1', 'Old task', 'pip', '{"id":"bp_solo_m1"}', '{}', 'done', 'Jobs/x', '2026-12-09T00:00:00Z')`).run();
    db.prepare(`INSERT INTO node_runs (id, job_id, node_id, iteration, status, attempt, agent, model_tier, cache_write_tokens, buckets) VALUES ('r1', 'job_1', 'plot', 0, 'succeeded', 1, 'pip', 'standard', 1000, 0.2)`).run();
    db.prepare(`INSERT INTO node_runs (id, job_id, node_id, iteration, status, attempt, agent, model_tier, buckets) VALUES ('r2', 'job_1', 'plot', 1, 'succeeded', 1, 'pip', 'standard', 0.1)`).run();
    db.prepare(`INSERT INTO artifacts (id, job_id, node_run_id, port, kind, path, meta_json, sha256) VALUES ('a1', 'job_1', 'r2', 'out', 'piece', 'Jobs/x/plot.1.md', '{}', 'h')`).run();
    db.close();

    const store = new Store(path);
    const runs = store.nodeRuns("job_1");
    expect(runs.map((r) => [r.id, r.nodeType, r.iteration, r.revision])).toEqual([
      ["r1", "plot", 0, 0],
      ["r2", "plot", 0, 1],
    ]);
    expect(runs[0]!.usage.cacheWriteTokens).toBe(1000);
    expect(store.artifacts("job_1")[0]).toMatchObject({ nodeId: "plot", revision: 1 });
    const detail = store.jobDetail("job_1")!;
    expect(detail.status).toBe("done");
    expect(detail.plan).toBeNull();
    expect(Number((store.db.prepare("PRAGMA user_version").get() as { user_version: number }).user_version)).toBe(MIGRATIONS.length);
    // Foreign keys are back on.
    expect(Number((store.db.prepare("PRAGMA foreign_keys").get() as { foreign_keys: number }).foreign_keys)).toBe(1);
    store.close();
  });

  it("is a no-op on an up-to-date database", () => {
    const db = openDb(":memory:");
    expect(migrate(db)).toBe(MIGRATIONS.length);
    expect(migrate(db)).toBe(MIGRATIONS.length);
    db.close();
  });
});
