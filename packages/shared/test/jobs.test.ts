import { describe, expect, it } from "vitest";
import { bucketsFor, parseReviseCommand, totalInputTokens, weightedTokens } from "../src/index.ts";

describe("token accounting", () => {
  // Shape of a real run from the M0 live spike: almost all input is cache.
  const real = { inputTokens: 7, outputTokens: 412, cacheReadTokens: 18_230, cacheWriteTokens: 5_120 };

  it("counts cache reads and writes, not just input_tokens", () => {
    expect(totalInputTokens(real)).toBe(7 + 18_230 + 5_120);
    expect(weightedTokens(real)).toBeCloseTo(7 + 0.1 * 18_230 + 1.25 * 5_120 + 5 * 412);
    // Ignoring cache would understate this run by more than 75%.
    expect(weightedTokens({ inputTokens: 7, outputTokens: 412 }) / weightedTokens(real)).toBeLessThan(0.25);
  });

  it("applies tier weights", () => {
    const u = { inputTokens: 10_000, outputTokens: 0 };
    expect(bucketsFor(u, "standard")).toBe(1);
    expect(bucketsFor(u, "fast")).toBeCloseTo(0.3);
    expect(bucketsFor(u, "deep")).toBe(5);
    expect(bucketsFor({ inputTokens: 0, outputTokens: 2_000 }, "standard")).toBe(1);
  });
});

describe("revise: command", () => {
  it.each([
    ["revise: make it shorter", "make it shorter"],
    ["  Revise:shorter please  ", "shorter please"],
    ["REVISE : add\nmore", "add\nmore"],
  ])("%j → %j", (input, out) => expect(parseReviseCommand(input)).toBe(out));
  it.each(["revise:", "revise the plan", "please revise: x"])("%j is not a revise command", (input) => expect(parseReviseCommand(input)).toBeNull());
});
