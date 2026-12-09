/**
 * Token accounting (design §8.7). One bucket = 10,000 standard-tier-equivalent
 * tokens; output tokens weigh 5× input.
 *
 * Real runs report almost all input as prompt-cache reads and writes, with
 * `input_tokens` in single digits (M0 spikes). Counting only `input_tokens`
 * would make every run look nearly free, so cache tokens are always counted.
 * Their weights follow the API's price ratios against plain input: a cache
 * write costs 1.25× and a cache read 0.1×. The raw counts are always stored as
 * well, so the weights can change later without losing information.
 */
import type { ModelTier, TokenUsage } from "./runner.ts";

export const TOKENS_PER_BUCKET = 10_000;
export const OUTPUT_WEIGHT = 5;
export const CACHE_WRITE_WEIGHT = 1.25;
export const CACHE_READ_WEIGHT = 0.1;
export const TIER_WEIGHTS: Record<ModelTier, number> = { fast: 0.3, standard: 1, deep: 5 };

export function weightedTokens(u: TokenUsage): number {
  return (
    u.inputTokens +
    CACHE_WRITE_WEIGHT * (u.cacheWriteTokens ?? 0) +
    CACHE_READ_WEIGHT * (u.cacheReadTokens ?? 0) +
    OUTPUT_WEIGHT * u.outputTokens
  );
}

export function bucketsFor(u: TokenUsage, tier: ModelTier): number {
  return (weightedTokens(u) * TIER_WEIGHTS[tier]) / TOKENS_PER_BUCKET;
}

/** All four raw counts as plain numbers. */
export function fullUsage(u: TokenUsage): Required<TokenUsage> {
  return {
    inputTokens: u.inputTokens,
    outputTokens: u.outputTokens,
    cacheReadTokens: u.cacheReadTokens ?? 0,
    cacheWriteTokens: u.cacheWriteTokens ?? 0,
  };
}

/** Every input token the model actually read, cached or not. */
export function totalInputTokens(u: TokenUsage): number {
  return u.inputTokens + (u.cacheReadTokens ?? 0) + (u.cacheWriteTokens ?? 0);
}

export function formatBuckets(b: number): string {
  return b < 0.01 && b > 0 ? "<0.01" : b.toFixed(2);
}
