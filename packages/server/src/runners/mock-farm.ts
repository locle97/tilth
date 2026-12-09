import type { RunRequest } from "@tilth/shared";
import { MockRunner, type MockScript } from "./mock-runner.ts";

/**
 * A MockRunner that writes plausible pieces from the prompt, for `--mock`
 * (trying the app with no CLI and no tokens) and for UI work. It reads the note
 * titles and any revision note out of the prompt so the result reflects them.
 */
export function mockFarmResponder(delayMs = 2500) {
  return (req: RunRequest, i: number): MockScript => {
    const task = /## Task, as the owner typed it\n`{3,}markdown\n([\s\S]*?)\n`{3,}/.exec(req.userPrompt)?.[1]?.trim() ?? "the task";
    const notes = [...req.userPrompt.matchAll(/^### Note: (.+?) \((.+?)\)$/gm)].map((m) => m[1]!);
    const revision = /## Revise this \(revision (\d+)\)[\s\S]*?Owner's note:\n`{3,}markdown\n([\s\S]*?)\n`{3,}/.exec(req.userPrompt);
    const who = /You are (\w+)/.exec(req.systemPrompt)?.[1] ?? "A farmhand";
    const lines = [
      `# ${task.split(/\r?\n/)[0]!.slice(0, 70)}`,
      "",
      `*(Mock run: ${who} did not call a model. Start without --mock to use your Claude login.)*`,
      "",
      notes.length ? `I read ${notes.length} note${notes.length === 1 ? "" : "s"} from your Brain:` : "No notes in your Brain matched this task, so this piece works from the task alone.",
      ...notes.map((t) => `- [[${t}]]`),
      "",
      "## Key points",
      "",
      "- The first point a real farmhand would make.",
      "- A second point, tied to your notes where it can be.",
      "- What is still open.",
    ];
    if (revision) lines.push("", `## Revised (${revision[1]})`, "", `Changed as asked: ${revision[2]!.trim()}`);
    if (/Long Table/.test(req.systemPrompt)) lines.push("", "*(Revised after reading the teammates' pieces on the board.)*");
    if (/judging a bake-off/.test(req.systemPrompt)) lines.splice(2, 0, "## Verdict", "", "Attempt A wins: it answers the question directly and cites its sources. (Mock verdict.)", "");
    const review = /review contract/.test(req.systemPrompt);
    if (review) {
      return {
        delayMs: Math.round(delayMs / 2),
        text: `${who} reviewed the piece. (Mock review.)\n\n- Reads clearly.\n\n{"score": 4, "verdict": "pass", "blocking": 0, "issues": []}`,
        usage: { inputTokens: 4, outputTokens: 120, cacheReadTokens: 0, cacheWriteTokens: 3_000 },
      };
    }
    return {
      delayMs,
      text: lines.join("\n"),
      toolCalls: req.allowedTools.includes("WebSearch") ? [{ name: "WebSearch", input: { query: task.slice(0, 80) } }] : [],
      usage: { inputTokens: 6 + i, outputTokens: 180, cacheReadTokens: 12_000, cacheWriteTokens: 2_400 },
    };
  };
}

export function createMockFarmRunner(delayMs?: number): MockRunner {
  return new MockRunner({ responder: mockFarmResponder(delayMs) });
}
