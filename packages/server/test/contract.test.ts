import { describe, expect, it } from "vitest";
import { runCliContract } from "../spikes/cli-contract.ts";

/**
 * Contract tests against the real Claude Code CLI with a scripted fake API.
 * Opt-in (TILTH_CLI_CONTRACT=1) because they need the `claude` binary; CI installs it.
 */
describe.runIf(process.env.TILTH_CLI_CONTRACT === "1")("Claude Code CLI contract", () => {
  it("enforces allowlists and hook blocking as docs/spikes.md records", async () => {
    const { cliVersion, outcomes } = await runCliContract(process.env.CLAUDE_BIN ?? "claude");
    const failed = outcomes.filter((o) => !o.pass);
    expect(failed, `CLI ${cliVersion}: ${JSON.stringify(failed, null, 2)}`).toEqual([]);
    // The acceptance criterion in plain terms: an excluded tool never yields a tool-call event.
    expect(outcomes.find((o) => o.id === "S1.1")?.evidence.bashToolCallEvents).toBe(0);
  }, 300_000);
});
