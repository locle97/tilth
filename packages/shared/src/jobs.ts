/**
 * Job board types shared by the server and the browser (design §8.2, §8.3).
 * M1 runs one fixed layout: Seed Shed → Plot → Barn (pass-through).
 */
import type { ModelTier, TokenUsage } from "./runner.ts";

/**
 * Job states. `delivered` is an M1 addition to §8.2: the Barn has a deliverable
 * and the job waits for the user's Accept or `revise:`. Accept moves it to `done`.
 */
export type JobStatus = "planned" | "running" | "paused" | "delivered" | "done" | "failed" | "cancelled";
export type PauseReason = "usage_limit" | "user_paused";
export type NodeRunStatus = "pending" | "running" | "succeeded" | "failed" | "skipped" | "cancelled";

/** The fixed M1 layout. */
export type SoloNodeId = "seed" | "plot" | "barn";
export const SOLO_NODES: readonly SoloNodeId[] = ["seed", "plot", "barn"];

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

export interface NodeRunView {
  id: string;
  nodeId: SoloNodeId;
  /** 0 for the first pass; n for the n-th revision. */
  iteration: number;
  attempt: number;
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
  nodeId: SoloNodeId;
  iteration: number;
  kind: "seed" | "piece" | "merge";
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

export interface JobSummary {
  id: string;
  task: string;
  agent: string;
  status: JobStatus;
  pauseReason: PauseReason | null;
  /** Brain-relative job folder, e.g. `Jobs/2026-12-09-summarise-soil-notes`. */
  folder: string;
  createdAt: string;
  finishedAt: string | null;
  usage: UsageTotals;
  revisions: number;
}

export interface JobDetail extends JobSummary {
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
  | "job.accepted";

/** Live-only messages on the socket (not persisted). */
export type LiveMessage =
  | { kind: "event"; event: JobEvent }
  | { kind: "text"; jobId: string; nodeRunId: string; text: string }
  | { kind: "hello"; lastSeq: number };

export interface CreateJobBody {
  task: string;
  agent: string;
}

export interface ReviseBody {
  note: string;
}

/** `revise: make it shorter` → "make it shorter"; anything else → null. */
export function parseReviseCommand(text: string): string | null {
  const m = /^\s*revise\s*:\s*([\s\S]*\S)\s*$/i.exec(text);
  return m ? m[1]! : null;
}
