/**
 * Job board types shared by the server and the browser (design §8.2, §8.3).
 */
import type { Range } from "./estimate.ts";
import type { Issue, Layout, NodeType } from "./layout.ts";
import type { ModelTier, TokenUsage } from "./runner.ts";

/**
 * Job states. `delivered` is an M1 addition to §8.2: the Barn has a deliverable
 * and the job waits for the user's Accept or `revise:`. A job whose deliverable
 * is missing a piece (a node skipped by failure) or carries a quality flag rests
 * in `done_partial` instead (§8.6); it can still be accepted or revised.
 * Accept moves either to `done`.
 */
export type JobStatus = "planned" | "running" | "paused" | "delivered" | "done_partial" | "done" | "failed" | "cancelled";
export type PauseReason = "usage_limit" | "user_paused" | "budget_cap" | "ask_user";
export type NodeRunStatus = "pending" | "running" | "succeeded" | "failed" | "skipped" | "cancelled";

/** States in which the job waits for Accept or `revise:`. */
export const REVIEWABLE: readonly JobStatus[] = ["delivered", "done_partial"];
export const isReviewable = (s: JobStatus) => (REVIEWABLE as readonly string[]).includes(s);

export interface LoadedNote {
  /** Brain-relative path, forward slashes. */
  path: string;
  title: string;
  /** Why it was loaded. */
  via: "pinned" | "search";
  /** Rough token count of what went into the prompt (after cutting). */
  tokens: number;
  truncated: boolean;
}

export interface UsageTotals extends Required<TokenUsage> {
  buckets: number;
}

export interface ReviewMeta {
  score: number | null;
  verdict: "pass" | "revise" | "unknown";
  blocking: number;
  issues: { severity?: string; where?: string; problem?: string; fix?: string }[];
}

export interface NodeRunView {
  id: string;
  /** Layout node id; Long Table steps are `<table>.r<round>.<seat>`. */
  nodeId: string;
  nodeType: NodeType | null;
  /** Loop iteration (0 for the first pass). */
  iteration: number;
  /** 0 for the job itself; n for the n-th `revise:`. */
  revision: number;
  attempt: number;
  /** The engine's wave counter when the run started. */
  waveStep: number | null;
  /** Review score, gauge outcome, skip reason and similar. */
  meta: Record<string, unknown>;
  agent: string | null;
  modelTier: ModelTier | null;
  status: NodeRunStatus;
  usage: UsageTotals;
  toolCalls: { name: string; outcome: "ok" | "error" | "refused" }[];
  error: string | null;
  startedAt: string | null;
  finishedAt: string | null;
}

export interface ArtifactView {
  id: string;
  nodeRunId: string;
  nodeId: string;
  iteration: number;
  revision: number;
  port: string;
  kind: "seed" | "piece" | "merge" | "review";
  /** Brain-relative path. */
  path: string;
  words: number;
  sha256: string;
}

export interface RevisionView {
  n: number;
  note: string;
  createdAt: string;
}

export interface MessageView {
  id: string;
  from: string;
  to: string;
  body: string;
  fromNode: string | null;
  writtenWave: number;
  deliveredWave: number | null;
  deliveredToRun: string | null;
  /** direct: the addressee's next run; barn: no later run, so the Barn read it; all: everyone later. */
  route: "direct" | "barn" | "all" | null;
}

export interface JobSummary {
  id: string;
  task: string;
  agent: string;
  blueprintId: string | null;
  blueprintName: string | null;
  status: JobStatus;
  pauseReason: PauseReason | null;
  /** Brain-relative job folder, e.g. `Jobs/2026-12-09-summarise-soil-notes`. */
  folder: string;
  createdAt: string;
  finishedAt: string | null;
  usage: UsageTotals;
  revisions: number;
  budget: number;
  estimate: Range | null;
}

export interface PartialInfo {
  /** Nodes skipped because they failed, or because their inputs were skipped. */
  missing: { node: string; label: string; reason: string }[];
  flags: string[];
}

/** What the browser needs of the compiled plan. */
export interface PlanSummary {
  layoutHash: string;
  waves: string[][];
  loops: { gauge: string; target: string; body: string[]; maxIterations: number }[];
  worstCaseRuns: number;
  estimate: Range;
  solo: Range;
  budget: number;
  needsDialog: boolean;
  nodes: Record<string, { type: NodeType; agent: string | null; wave: number; runs: number; worstRuns: number; passThrough: boolean; estimate: Range }>;
}

export interface JobDetail extends JobSummary {
  layout: Layout | null;
  plan: PlanSummary | null;
  messages: MessageView[];
  partial: PartialInfo | null;
  error: string | null;
  resetsAt: string | null;
  nodeRuns: NodeRunView[];
  artifacts: ArtifactView[];
  loadedNotes: LoadedNote[];
  revisionNotes: RevisionView[];
  /** The current deliverable (latest Barn artifact), with its text. */
  deliverable: (ArtifactView & { text: string }) | null;
  /** Where Accept filed the deliverable, once accepted. */
  acceptedPath: string | null;
}

export interface FarmhandView {
  id: string;
  name: string;
  role: string;
  skills: string[];
  tools: string[];
  preferredTier: ModelTier;
  rules: string[];
  /** Problems found reading the file (unknown tools etc.); shown on the card. */
  warnings: string[];
}

/** Persisted event, as stored in `events` and pushed over the WebSocket. */
export interface JobEvent {
  seq: number;
  jobId: string | null;
  ts: string;
  type: JobEventType;
  data: Record<string, unknown>;
}

export type JobEventType =
  | "job.created"
  | "job.status"
  | "node.status"
  | "notes.loaded"
  | "tool.call"
  | "tool.refused"
  | "usage"
  | "artifact.written"
  | "job.revise"
  | "job.accepted"
  | "wave.started"
  | "wave.finished"
  | "message.written"
  | "message.delivered"
  | "message.dropped"
  | "loop.retry"
  | "loop.exhausted"
  | "budget.cap_reached"
  | "budget.raised";

/** Live-only messages on the socket (not persisted). */
export type LiveMessage =
  | { kind: "event"; event: JobEvent }
  | { kind: "text"; jobId: string; nodeRunId: string; text: string }
  | { kind: "hello"; lastSeq: number };

export interface CreateJobBody {
  task: string;
  /** Solo's farmhand. Other Blueprints name their own. */
  agent?: string;
  /** A starter Blueprint id; default Solo. */
  blueprint?: string;
  /** Budget cap in buckets; default 1.5 × the high estimate (§8.7). */
  budget?: number;
}

export interface BlueprintView {
  id: string;
  name: string;
  description: string;
  layout: Layout;
  plan: PlanSummary | null;
  issues: Issue[];
}

export interface EstimateBody {
  blueprint?: string;
  agent?: string;
}

export interface ReviseBody {
  note: string;
}

/** `revise: make it shorter` → "make it shorter"; anything else → null. */
export function parseReviseCommand(text: string): string | null {
  const m = /^\s*revise\s*:\s*([\s\S]*\S)\s*$/i.exec(text);
  return m ? m[1]! : null;
}
