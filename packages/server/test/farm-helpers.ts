import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach } from "vitest";
import type { AgentRunner } from "@tilth/shared";
import { Brain } from "../src/brain/brain.ts";
import { NotesIndex } from "../src/brain/notes-index.ts";
import { Store } from "../src/db/store.ts";
import { Farm } from "../src/engine/farm.ts";
import { seedStarterFarm } from "../src/farm/farmhands.ts";

const dirs: string[] = [];
const cleanups: (() => Promise<void> | void)[] = [];

afterEach(async () => {
  for (const c of cleanups.splice(0)) await c();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

export function tempDir(): string {
  const d = mkdtempSync(join(tmpdir(), "tilth-test-"));
  dirs.push(d);
  return d;
}

export interface TestFarm {
  dir: string;
  brain: Brain;
  store: Store;
  index: NotesIndex;
  farm: Farm;
}

/** A farm on a temp Brain and database. Pass `dir` to reopen an existing one (restart). */
export async function makeFarm(runner: AgentRunner, opts: { dir?: string; now?: () => Date; concurrency?: number } = {}): Promise<TestFarm> {
  const dir = opts.dir ?? tempDir();
  const brain = new Brain(join(dir, "Brain"));
  await brain.ensureLayout();
  await seedStarterFarm(brain);
  const store = new Store(join(dir, "tilth.db"));
  const index = new NotesIndex(store.db, brain.root);
  await index.rebuild();
  const farm = new Farm({ store, brain, index, runner, retryDelayMs: 0, ...(opts.now ? { now: opts.now } : {}), ...(opts.concurrency ? { concurrency: opts.concurrency } : {}) });
  cleanups.push(async () => {
    // A "crashed" farm has drives that never settle; do not wait on them for long.
    await Promise.race([farm.idle().catch(() => {}), new Promise((r) => setTimeout(r, 200))]);
    try {
      store.close();
    } catch {
      /* already closed */
    }
  });
  return { dir, brain, store, index, farm };
}

/** Polls until fn returns truthy. */
export async function until<T>(fn: () => T | Promise<T>, ms = 3000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > end) throw new Error("timed out waiting");
    await new Promise((r) => setTimeout(r, 10));
  }
}
