/**
 * Cost estimation (design §8.7), in buckets.
 *
 *   node estimate = (weighted input + 5 × output_est) × tier_weight / 10,000
 *
 * Real `claude -p` runs report almost no fresh input: the prompt is written to
 * the prompt cache on the first turn and read back from it on every later turn
 * (M0 spikes, M1 live check). So the estimate prices input the way the runs are
 * actually billed in buckets.ts:
 *
 *   - the whole prompt is a cache write once (1.25×);
 *   - each extra turn a tool causes re-reads the prompt from the cache (0.1×);
 *   - tool results are new input, written once (1.25×).
 *
 * After 5 completed runs of the same (node type, agent, tier) the defaults are
 * replaced by the observed median (low) and 90th percentile (high).
 */
import { CACHE_READ_WEIGHT, CACHE_WRITE_WEIGHT, OUTPUT_WEIGHT, TIER_WEIGHTS, TOKENS_PER_BUCKET } from "./buckets.ts";
import type { ModelTier } from "./runner.ts";

/** Role, standing rules and contract (§8.7). */
export const SYSTEM_PROMPT_TOKENS = 1_200;
export const BOARD_DIGEST_TOKENS = 3_000;
export const OUTPUT_EST = {
  plot: 1_200,
  barn: 1_500,
  inspector_hut: 500,
  judge: 20,
  long_table: 1_200,
  stall_prepare: 400,
  stall_commit: 200,
} as const;
/** Tokens a tool's results add to a run (§8.7 tool allowance). */
export const TOOL_ALLOWANCE: Record<string, number> = { WebSearch: 6_000, WebFetch: 4_000 };
export const CONNECTOR_READ_ALLOWANCE = 4_000;
/** Extra model turns assumed per tool the run may call (each re-reads the cached prompt). */
export const TURNS_PER_TOOL = 2;
export const MAX_EXTRA_TURNS = 6;
/** Default spread between the low and high estimate before there is history. */
export const DEFAULT_HIGH_FACTOR = 1.5;
/** Runs of the same kind needed before observed figures replace the defaults. */
export const OBSERVED_MIN_RUNS = 5;

export const BUDGET_FACTOR = 1.5;
export const MAX_JOB_BUDGET = 100;
export const MAX_DAY_BUDGET = 400;
/** Above this high estimate the full estimate dialog appears before Start. */
export const DIALOG_THRESHOLD = 30;

export interface Range {
  low: number;
  high: number;
}

export interface RunShape {
  inputTokens: number;
  outputTokens: number;
  tools: string[];
  tier: ModelTier;
}

export function toolAllowance(tool: string): number {
  return TOOL_ALLOWANCE[tool] ?? CONNECTOR_READ_ALLOWANCE;
}

/** Buckets for one run of the given shape, priced as runs are billed (see file comment). */
export function estimateRunBuckets(s: RunShape): number {
  const toolTokens = s.tools.reduce((a, t) => a + toolAllowance(t), 0);
  const extraTurns = Math.min(MAX_EXTRA_TURNS, TURNS_PER_TOOL * s.tools.length);
  const weightedInput = CACHE_WRITE_WEIGHT * (s.inputTokens + toolTokens) + CACHE_READ_WEIGHT * s.inputTokens * extraTurns;
  return ((weightedInput + OUTPUT_WEIGHT * s.outputTokens) * TIER_WEIGHTS[s.tier]) / TOKENS_PER_BUCKET;
}

export function defaultRange(buckets: number): Range {
  return { low: buckets, high: buckets * DEFAULT_HIGH_FACTOR };
}

/** Observed history: `${nodeType}|${agent}|${tier}` → buckets of completed runs. */
export type ObservedCosts = Record<string, number[]>;
export const observedKey = (type: string, agent: string | null, tier: ModelTier) => `${type}|${agent ?? ""}|${tier}`;

export function quantile(sorted: number[], q: number): number {
  if (!sorted.length) return 0;
  const pos = (sorted.length - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  return sorted[lo]! + (sorted[hi]! - sorted[lo]!) * (pos - lo);
}

export function observedRange(samples: number[] | undefined): Range | null {
  if (!samples || samples.length < OBSERVED_MIN_RUNS) return null;
  const s = [...samples].sort((a, b) => a - b);
  return { low: quantile(s, 0.5), high: quantile(s, 0.9) };
}

/** Default per-job cap: 1.5 × the high estimate, at most 100 buckets (§8.7). */
export function defaultBudget(high: number): number {
  return Math.min(MAX_JOB_BUDGET, Math.max(0.5, Math.ceil(high * BUDGET_FACTOR * 10) / 10));
}

export const tokensOf = (text: string) => Math.ceil(text.length / 4);
