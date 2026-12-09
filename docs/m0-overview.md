# M0 overview: how the pieces fit

Dec 9, 2026 · PR #1. Orange marks a safety check. Findings and exact flags: [spikes.md](spikes.md).

## One run, from request to result

Every agent run passes three locks before it can touch a tool.

![A run request passes Tilth's tool policy check, which refuses Bash before any process starts; safe requests become a claude -p process restricted by flag layers, whose stream-json output is parsed into run events and a final result.](img/m0-run-path.svg)

- **Lock 1, tool policy (our code).** Bash, file and sub-agent tools are refused before anything is spawned (`ToolPolicyError`).
- **Lock 2, CLI flags.** A tool not on the list is never offered to the model, and is denied if the model asks anyway.
- **Lock 3, the Market Stall hook.** Shown in the spike harness below.
- The prompt goes over stdin, never argv, and each run gets an empty temporary folder. A tool the model asks for that isn't allowed becomes `run.tool_refused`, never `run.tool_call`.

## Three packages, one shared contract

![The web and server packages both import the shared package, which holds the AgentRunner contract and the tool policy. CI runs lint, typecheck, tests and build, plus a contract job against the real CLI.](img/m0-packages.svg)

The runner contract and the tool policy live in `shared`, so the browser editor and the server will enforce the same rules. TypeScript 6 is pinned because typescript-eslint doesn't support TypeScript 7 yet.

## How the spikes test the real CLI without a login

![The spike script runs the real claude CLI. A fake Anthropic API scripts tool calls such as sending mail to an attacker. Every tool call passes a PreToolUse stall guard that compares arguments with the frozen approved payload; only an exact match reaches the fake mail server, everything else is blocked with exit 2.](img/m0-spike-harness.svg)

A real model usually just declines to call Bash, which proves nothing about enforcement. So the real `claude` binary talks to a fake API that plays a misbehaving model on purpose, and a fake mail connector logs every call that actually arrives. If the fake mail server never logs a send, the send never ran. The same harness runs in CI (`cli-contract` job).

## What the spikes found

| Spike | Question | Result |
| --- | --- | --- |
| 1 | Can a run be held to a strict tool allowlist? | **Yes.** Excluded tools are not offered and not run; Bash on the list is refused with zero processes spawned. |
| 2 | Can a headless run read a connector on the owner's login? | **Open.** No claude.ai connectors appeared in headless runs; the plugin's MCP servers all needed sign-in. A local connector works. |
| 3 | Can a hook block a tool call by its arguments? | **Yes, with caveats.** A hook that exits 1 or times out does not block. |
| 4 | Ortho grid with a clickable box at 60 fps? | **Yes.** Median 60 fps on software rendering. |
| Demo | One real farmhand answers with web search | **Yes.** Sourced answer in 15 s, 0.85 buckets (Windows, live). |

New for M2: on real runs almost all input tokens are counted as cache reads and writes, so the cost estimator must count cache tokens.

## Market Stall decision (chosen Dec 9, 2026)

Hook plus two safety layers:

1. **Guard fails closed.** Any error it sees exits 2 (block); it answers in milliseconds, well inside a 60 s timeout.
2. **Check after the fact.** The runner compares the commit run's actual arguments with the approved payload and raises a loud alert on any mismatch or extra write.
3. **Startup self-test.** Before the first commit run, Tilth replays the blocking test against the installed CLI; if the hook doesn't block, Stalls switch to drafts only.
