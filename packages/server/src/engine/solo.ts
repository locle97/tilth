/**
 * M1's engine: the fixed layout Seed Shed → Plot → Barn (pass-through) for one
 * farmhand. M2 replaces this with the wave engine; the job board, Brain writes,
 * recovery rules and event stream stay.
 *
 * Rules carried over from the design:
 *  - Finished nodes are never re-run (§8.3 recovery).
 *  - On start-up, a `running` node run is marked failed (interrupted) and the
 *    node is re-queued as a new attempt.
 *  - A crash or timeout is retried once after 5 s; a usage limit pauses (§8.6).
 *  - Agents never write files; the engine files every artifact (§9.4).
 */
import {
  DEFAULT_MAX_TURNS,
  type AgentRunner,
  type JobDetail,
  type JobStatus,
  type LiveMessage,
  type RunEvent,
  type RunResult,
  type SoloNodeId,
} from "@tilth/shared";
import { brainJoin, sha256, type Brain } from "../brain/brain.ts";
import type { NotesIndex } from "../brain/notes-index.ts";
import type { Store } from "../db/store.ts";
import { loadFarmhands, loadFarmRules, type Farmhand } from "../farm/farmhands.ts";
import { assemblePrompt, DEFAULT_PIECE } from "../farm/prompt.ts";
import { loadSeedPacket } from "../farm/seed-shed.ts";
import { renderBoard } from "./board.ts";

export const SOLO_LAYOUT = {
  schema: "tilth.layout/1",
  id: "bp_solo_m1",
  name: "Solo (M1 fixed layout)",
  nodes: [
    { id: "seed", type: "seed_shed", pos: [2, 6], config: { brain_notes: [], brain_search: { query: "{{task}}", top_k: 5 } } },
    { id: "plot", type: "plot", pos: [7, 6], config: { piece: DEFAULT_PIECE, board: "inputs", timeout_s: 300, on_fail: "halt" } },
    { id: "barn", type: "barn", pos: [12, 6], config: { mode: "pass_through" } },
  ],
  edges: [
    { from: "seed.out", to: "plot.in", kind: "path" },
    { from: "plot.out", to: "barn.in", kind: "path" },
  ],
};
export const SOLO_PLAN = { waves: [["seed"], ["plot"], ["barn"]], worst_case_runs: 1 };

export const MAX_TASK_CHARS = 4_000;
export const MAX_NOTE_CHARS = 2_000;
/** Attempts per node per iteration, across retries and restarts. */
export const MAX_ATTEMPTS = 4;

export class FarmError extends Error {
  readonly status: number;
  constructor(status: number, msg: string) {
    super(msg);
    this.status = status;
    this.name = "FarmError";
  }
}

export interface FarmOptions {
  store: Store;
  brain: Brain;
  index: NotesIndex;
  runner: AgentRunner;
  /** Delay before retrying a crashed or timed-out run. Default 5 s (§8.6). */
  retryDelayMs?: number;
  plotTimeoutMs?: number;
  now?: () => Date;
  log?: (msg: string) => void;
}

/** Local calendar date, YYYY-MM-DD. */
export function localDate(d: Date): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

/** "Summarise what I know about crop rotation!" → "summarise-what-i-know-about-crop". */
export function slugify(text: string, maxWords = 6, maxLen = 48): string {
  const words = text
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/đ/gi, "d")
    .toLowerCase()
    .match(/[a-z0-9]+/g);
  let slug = (words ?? []).slice(0, maxWords).join("-");
  if (slug.length > maxLen) slug = slug.slice(0, maxLen).replace(/-[^-]*$/, "") || slug.slice(0, maxLen);
  return slug || "job";
}

function frontMatter(fields: Record<string, string | number>): string {
  const lines = Object.entries(fields).map(([k, v]) => `${k}: ${typeof v === "number" ? v : JSON.stringify(v)}`);
  return `---\n${lines.join("\n")}\n---\n\n`;
}

const stripFrontMatter = (s: string) => s.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n\r?\n?/, "");
const wordCount = (s: string) => (s.match(/\S+/g) ?? []).length;

type Outcome = { kind: "ok" } | { kind: "paused" } | { kind: "failed"; error: string } | { kind: "cancelled" };

export class Farm {
  private readonly o: Required<Omit<FarmOptions, "log">> & { log: (m: string) => void };
  private readonly drives = new Map<string, Promise<void>>();
  private readonly activeRun = new Map<string, string>();
  private readonly cancelled = new Set<string>();
  private readonly live = new Set<(m: LiveMessage) => void>();

  constructor(opts: FarmOptions) {
    this.o = {
      retryDelayMs: 5_000,
      plotTimeoutMs: 300_000,
      now: () => new Date(),
      log: () => {},
      ...opts,
    };
  }

  get store(): Store {
    return this.o.store;
  }

  onLive(fn: (m: LiveMessage) => void): () => void {
    this.live.add(fn);
    return () => this.live.delete(fn);
  }

  async farmhands(): Promise<Farmhand[]> {
    return loadFarmhands(this.o.brain);
  }

  // ---- user actions ----

  async createJob(task: string, agent: string): Promise<string> {
    const t = task.trim();
    if (!t) throw new FarmError(400, "Type a task first.");
    if (t.length > MAX_TASK_CHARS) throw new FarmError(400, `Tasks are limited to ${MAX_TASK_CHARS} characters.`);
    const hands = await this.farmhands();
    if (!hands.some((h) => h.id === agent)) throw new FarmError(400, `No farmhand called "${agent}". Pick one of: ${hands.map((h) => h.id).join(", ")}.`);
    const date = localDate(this.o.now());
    const slug = slugify(t);
    const folder = await this.o.brain.createJobFolder(`${date}-${slug}`);
    const id = `job_${date}_${slug.slice(0, 24)}_${Math.random().toString(16).slice(2, 6)}`;
    this.o.store.createJob({ id, task: t, agent, folder, layout: { ...SOLO_LAYOUT, agent }, plan: SOLO_PLAN });
    this.start(id);
    return id;
  }

  async accept(jobId: string): Promise<string> {
    const job = this.requireJob(jobId);
    if (job.status !== "delivered") throw new FarmError(409, `Only a delivered job can be accepted (this one is ${job.status}).`);
    const detail = await this.job(jobId);
    if (!detail?.deliverable) throw new FarmError(409, "This job has no deliverable to accept.");
    const date = localDate(this.o.now());
    const name = job.folder.split("/").pop()!;
    const body = stripFrontMatter(detail.deliverable.text);
    const filed = await this.o.brain.writeNew(
      `Inbox/${name}.md`,
      frontMatter({ tilth_job: job.id, farmhand: job.agent, task: job.task, accepted: date }) + body,
    );
    await this.o.brain.appendLine(
      `Daily/${date}.md`,
      `- Accepted [[${filed.replace(/\.md$/, "")}]] by ${job.agent}: ${job.task.replace(/\s+/g, " ").slice(0, 120)}`,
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
    if (job.status !== "delivered") throw new FarmError(409, `Only a delivered job can be revised (this one is ${job.status}).`);
    const rev = this.o.store.addRevision(jobId, n);
    this.start(jobId);
    return rev;
  }

  async cancel(jobId: string): Promise<void> {
    const job = this.requireJob(jobId);
    if (!["planned", "running", "paused"].includes(job.status)) throw new FarmError(409, `This job is already ${job.status}.`);
    this.cancelled.add(jobId);
    const run = this.activeRun.get(jobId);
    if (run) await this.o.runner.cancel(run);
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
      .catch((e: unknown) => {
        this.o.log(`Job ${jobId} crashed: ${(e as Error).stack ?? e}`);
        try {
          this.o.store.interruptRuns(jobId);
          this.o.store.setJobStatus(jobId, "failed", { error: `Internal error: ${(e as Error).message}` });
        } catch {
          /* store closed */
        }
      })
      .finally(() => this.drives.delete(jobId));
    this.drives.set(jobId, p);
  }

  private async drive(jobId: string): Promise<void> {
    const store = this.o.store;
    const job = this.requireJob(jobId);
    const iteration = store.revisions(jobId).length;
    store.setJobStatus(jobId, "running");

    const finish = async (status: JobStatus, extra: Parameters<Store["setJobStatus"]>[2] = {}) => {
      store.setJobStatus(jobId, status, extra);
      await this.writeBoard(jobId);
    };

    // Seed Shed (once per job; revisions reuse the same notes).
    if (!store.succeededRun(jobId, "seed", 0)) await this.runSeed(job);
    if (this.cancelled.has(jobId)) return finish("cancelled");

    // Plot.
    if (!store.succeededRun(jobId, "plot", iteration)) {
      const out = await this.runPlot(job, iteration);
      if (out.kind === "paused") return; // status already set
      if (out.kind === "cancelled") return finish("cancelled");
      if (out.kind === "failed") return finish("failed", { error: out.error });
    }
    if (this.cancelled.has(jobId)) return finish("cancelled");

    // Barn (pass-through): the Plot's piece becomes the deliverable.
    if (!store.succeededRun(jobId, "barn", iteration)) await this.runBarn(job, iteration);
    await finish("delivered");
  }

  private async runSeed(job: { id: string; task: string; folder: string }): Promise<void> {
    const store = this.o.store;
    const runId = store.createNodeRun({ jobId: job.id, nodeId: "seed", iteration: 0, attempt: store.attempts(job.id, "seed", 0) + 1, agent: null, tier: null });
    store.startNodeRun(runId);
    const packet = await loadSeedPacket(this.o.brain, this.o.index, job.task);
    store.appendEvent(job.id, "notes.loaded", { nodeRunId: runId, notes: packet.notes });
    const lines = [
      "# Seed packet",
      "",
      "## Task",
      "",
      job.task,
      "",
      "## Notes loaded from the Brain",
      "",
      ...(packet.notes.length
        ? packet.notes.map((n) => `- [[${n.path.replace(/\.md$/, "")}|${n.title}]] (${n.via}, ~${n.tokens} tokens${n.truncated ? ", cut to fit" : ""})`)
        : ["- None matched this task."]),
      "",
    ];
    const text = frontMatter({ tilth_job: job.id, node: "seed" }) + lines.join("\n");
    const path = await this.writeArtifact(job.folder, "seed", 0, text);
    store.finishNodeRun(runId, {
      status: "succeeded",
      artifact: { nodeRunId: runId, port: "out", kind: "seed", path, sha256: sha256(text), meta: { words: 0, notes: packet.notes, task: job.task } },
    });
  }

  private async runPlot(job: { id: string; task: string; folder: string; agent: string }, iteration: number): Promise<Outcome> {
    const store = this.o.store;
    const hands = await this.farmhands();
    const hand = hands.find((h) => h.id === job.agent);
    if (!hand) return { kind: "failed", error: `The farmhand file for "${job.agent}" is gone from Brain/Hands.` };
    const farmRules = await loadFarmRules(this.o.brain);

    // Rebuild the prompt from what is on disk, so a restart sees the same inputs.
    const seedArt = store.artifacts(job.id).find((a) => a.kind === "seed");
    const notes = (seedArt?.meta.notes as { path: string }[] | undefined) ?? [];
    const packet = await loadSeedPacket(this.o.brain, this.o.index, job.task, { pinned: notes.map((n) => n.path), topK: 0 });
    let revision: { n: number; previous: string; note: string } | undefined;
    if (iteration > 0) {
      const prev = store.artifacts(job.id).filter((a) => a.kind === "merge" && a.iteration === iteration - 1).pop();
      const previous = prev ? stripFrontMatter(await this.o.brain.read(prev.path).catch(() => "")) : "";
      const note = store.revisions(job.id).find((r) => r.n === iteration)?.note ?? "";
      revision = { n: iteration, previous, note };
    }
    const prompt = assemblePrompt({
      hand,
      farmRules,
      task: job.task,
      piece: DEFAULT_PIECE,
      notes: packet.contents,
      today: localDate(this.o.now()),
      ...(revision ? { revision } : {}),
    });

    let tries = 0;
    for (;;) {
      const attempt = store.attempts(job.id, "plot", iteration) + 1;
      if (attempt > MAX_ATTEMPTS) return { kind: "failed", error: `The plot failed ${MAX_ATTEMPTS} times; giving up.` };
      tries++;
      const runId = store.createNodeRun({ jobId: job.id, nodeId: "plot", iteration, attempt, agent: hand.id, tier: hand.preferredTier });
      store.startNodeRun(runId);
      this.activeRun.set(job.id, runId);
      let result: RunResult;
      try {
        result = await this.o.runner.run(
          {
            runId,
            systemPrompt: prompt.systemPrompt,
            userPrompt: prompt.userPrompt,
            modelTier: hand.preferredTier,
            allowedTools: hand.tools,
            timeoutMs: this.o.plotTimeoutMs,
            maxTurns: DEFAULT_MAX_TURNS,
          },
          (e) => this.onRunEvent(job.id, e),
        );
      } catch (e) {
        result = { status: "error", text: "", usage: { inputTokens: 0, outputTokens: 0 }, toolCalls: [], errorDetail: (e as Error).message };
      } finally {
        this.activeRun.delete(job.id);
      }

      if (result.status === "ok" && result.text.trim()) {
        const body = result.text.trim() + "\n";
        const text = frontMatter({ tilth_job: job.id, node: "plot", farmhand: hand.id, iteration }) + body;
        const path = await this.writeArtifact(job.folder, "plot", iteration, text);
        store.finishNodeRun(runId, {
          status: "succeeded",
          usage: result.usage,
          toolCalls: result.toolCalls,
          artifact: { nodeRunId: runId, port: "out", kind: "piece", path, sha256: sha256(text), meta: { words: wordCount(body), farmhand: hand.id } },
        });
        return { kind: "ok" };
      }

      const error = result.status === "ok" ? "The farmhand handed in nothing." : result.errorDetail || result.status;
      const status = result.status === "cancelled" || this.cancelled.has(job.id) ? "cancelled" : "failed";
      store.finishNodeRun(runId, { status, usage: result.usage, toolCalls: result.toolCalls, error });
      if (status === "cancelled") return { kind: "cancelled" };
      if (result.status === "usage_limit") {
        store.setJobStatus(job.id, "paused", { pauseReason: "usage_limit", error, resetsAt: result.resetsAt ?? null });
        await this.writeBoard(job.id);
        return { kind: "paused" };
      }
      if (tries >= 2) return { kind: "failed", error };
      this.o.log(`Plot attempt ${attempt} for ${job.id} failed (${error}); retrying in ${this.o.retryDelayMs} ms`);
      await new Promise((r) => setTimeout(r, this.o.retryDelayMs));
      if (this.cancelled.has(job.id)) return { kind: "cancelled" };
    }
  }

  private async runBarn(job: { id: string; task: string; folder: string; agent: string }, iteration: number): Promise<void> {
    const store = this.o.store;
    const piece = store.artifacts(job.id).filter((a) => a.kind === "piece" && a.iteration === iteration).pop();
    if (!piece) throw new Error("Barn has no input");
    const runId = store.createNodeRun({ jobId: job.id, nodeId: "barn", iteration, attempt: store.attempts(job.id, "barn", iteration) + 1, agent: null, tier: null });
    store.startNodeRun(runId);
    const body = stripFrontMatter(await this.o.brain.read(piece.path));
    const text = frontMatter({ tilth_job: job.id, task: job.task, farmhand: job.agent, revision: iteration, date: localDate(this.o.now()) }) + body;
    const path = await this.writeArtifact(job.folder, "barn", iteration, text);
    store.finishNodeRun(runId, {
      status: "succeeded",
      artifact: { nodeRunId: runId, port: "out", kind: "merge", path, sha256: sha256(text), meta: { words: wordCount(body), from: piece.path } },
    });
  }

  private onRunEvent(jobId: string, e: RunEvent): void {
    if (e.type === "run.text") this.emitLive({ kind: "text", jobId, nodeRunId: e.runId, text: e.text });
    else if (e.type === "run.tool_call") this.o.store.appendEvent(jobId, "tool.call", { nodeRunId: e.runId, name: e.name }); // never the arguments
    else if (e.type === "run.tool_refused") this.o.store.appendEvent(jobId, "tool.refused", { nodeRunId: e.runId, name: e.name, reason: e.reason });
  }

  private emitLive(m: LiveMessage): void {
    for (const l of this.live) l(m);
  }

  /**
   * Files one artifact as `<node>[.<iteration>].md` in the job folder. A file
   * already there that no artifact record claims was left by an interrupted run
   * and is replaced, so a restart never produces a duplicate deliverable.
   */
  private async writeArtifact(folder: string, nodeId: SoloNodeId, iteration: number, text: string): Promise<string> {
    const rel = brainJoin(folder, iteration ? `${nodeId}.${iteration}.md` : `${nodeId}.md`);
    if ((await this.o.brain.exists(rel)) && !this.o.store.isArtifactPath(rel)) return this.o.brain.replaceOwned(rel, text);
    return this.o.brain.writeNew(rel, text);
  }

  private async writeBoard(jobId: string): Promise<void> {
    const job = await this.job(jobId);
    if (!job) return;
    await this.o.brain.replaceOwned(brainJoin(job.folder, "_board.md"), renderBoard(job));
  }
}
