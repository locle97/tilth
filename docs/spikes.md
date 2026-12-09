# M0 spikes: findings

Dec 9, 2026 · Claude Code CLI **2.1.340** · Node 22 · Linux

This records what the four M0 spikes (design §11, Jira TIL-6) found, the exact CLI flags Tilth uses, and the proposed decision on the §8.8 fallback.

## How the spikes were run

The riskiest assumptions are about how the Claude Code CLI behaves, so they need the real CLI. Running them against a real model has two problems: it needs a login, and a model cannot be made to misbehave on demand (it will usually just refuse to call Bash, which proves nothing about enforcement).

So spikes 1 and 3 run the **real `claude` binary** against a **scripted fake Anthropic API** (`packages/server/spikes/fake-anthropic.ts`, set through `ANTHROPIC_BASE_URL`). The fake "model" asks for exactly the tool calls each scenario needs, including forbidden ones. A tiny stdio MCP server (`spikes/fake-mcp-mail.mjs`, with a read tool `search` and a write tool `send`) appends every call that actually reaches it to a file, so each scenario proves whether a call **executed**, not only whether the model asked for it.

| What | Command | Needs |
| --- | --- | --- |
| Spikes 1 and 3 (report) | `pnpm spike:cli` | `claude` on PATH; no login, no tokens |
| Same, as a test | `TILTH_CLI_CONTRACT=1 pnpm --filter @tilth/server test` | same; runs in CI (`cli-contract` job) |
| Spike 1 live, spike 2, demo path | `pnpm spike:live [--connector-tool <name>]` | `claude` logged in; spends a few cents of usage |
| M0 demo | `pnpm demo "your question"` | `claude` logged in |
| Spike 4 | `pnpm --filter @tilth/web build && pnpm --filter @tilth/web spike:fps` | Playwright + Chromium |

Raw evidence is written to `.spike-out/*.json` (git-ignored).

## Results at a glance

| Spike | Question | Result |
| --- | --- | --- |
| 1 | Can a headless run be held to a strict tool allowlist, with streamed events and token usage? | **Yes.** 6 of 6 scenarios pass. Excluded tools are not even offered to the model, and calls to them are not executed. |
| 1 | Is a run with Bash on the allowlist refused before any process starts? | **Yes.** `ToolPolicyError`, zero spawns (unit test and contract scenario S1.4). |
| 2 | Can a headless run on the user's login make a connector read call? | **Partly answered.** The live run on Windows found no connected connector to call: claude.ai connectors did not show up in a headless run, and the plugin MCP servers it saw all needed sign-in. The local-MCP half is proven (S1.3). |
| 3 | Can a hook block a tool call at argument level (Stall commit)? | **Yes, with two caveats** (a hook that crashes with exit 1, or times out, does *not* block). Decided: hook plus an after-the-fact check and a startup canary. |
| 4 | Orthographic three.js grid with one clickable box at 60 fps? | **Yes.** Median 60 fps, minimum 55.8, on software rendering (SwiftShader); click registers. |

## Spike 1: tool allowlist, stream, usage

### Exact flags (ClaudeCodeRunner, `packages/server/src/runners/claude-code-runner.ts`)

```
claude -p
  --output-format stream-json --verbose     # one JSON object per line
  --no-session-persistence                  # nothing written to ~/.claude/projects
  --setting-sources ""                      # ignore user/project/local settings: their hooks and allow rules never reach a farmhand
  --model <id or alias>                     # from the tier map: fast=haiku, standard=sonnet, deep=opus
  --max-turns <n>                           # default 12
  --tools "<allowed built-ins>"             # "" = no built-in tools at all; e.g. "WebSearch"
  --permission-mode dontAsk                 # anything not pre-approved is denied, never prompted
  --disallowedTools Bash,BashOutput,...     # every forbidden tool named explicitly (belt and braces)
  --allowedTools <allowlist>                # pre-approves exactly the allowlist (omitted when empty)
  --strict-mcp-config [--mcp-config <json>] # only the connectors Tilth passes
  [--settings <json>]                       # Stall commit runs only: the PreToolUse guard
  --system-prompt "<role + rules + contract>"
```

The user prompt goes over **stdin**, never argv (no length limit, not visible in `ps`). Each run gets a fresh empty temporary directory as its working directory, deleted afterwards.

### Scenarios (fake API, real CLI)

| ID | Scenario | Evidence |
| --- | --- | --- |
| S1.0 | No tools: text, usage, model | `status: ok`, usage `100 in / 20 out` (matches what the fake API reported), model id sent exactly as mapped, system prompt is ours |
| S1.1 | Empty allowlist; the model calls `Bash {"command":"touch …"}` | Tools offered to the model: none. CLI answers `No such tool available: Bash. Bash is disabled for this session`. Marker file not created. Zero `run.tool_call` events. |
| S1.2 | Allowlist `[WebFetch]`; the model calls `Write` | Offered: `WebFetch` only. `Write` not executed; file not created. |
| S1.3 | Connector server loaded, allowlist `[mcp__farmmail__search]`; the model calls `send`, then `search` | `send` denied ("don't ask mode") and **not received by the server**; `search` executed. |
| S1.5 | The model calls tools that exist inside the CLI but were not offered: `ToolSearch`, `DeferredToolPlaceholder`, `Agent` | All three answered `No such tool available`. |
| S1.4 | Allowlist contains `Bash` | `ToolPolicyError` thrown before spawn; spawn count 0. |

### What we learned about the stream

- Line types used: `system/init` (tools, model, `mcp_servers` with status), `assistant` (text and `tool_use` blocks), `user` (`tool_result` with `is_error`), `result` (final text, `usage`, `num_turns`, `permission_denials`, `terminal_reason`). Also seen and ignored: `system/permission_denied`, `system/status`, hook events.
- **Usage is only reliable on the `result` line.** The streamed `assistant` messages carry the usage from the start of each API call (`output_tokens: 1`). So the water tank updates per run, not per token, in M1. Per-turn updates would need `--include-partial-messages`; not worth it yet.
- `usage.input_tokens` excludes cache reads and writes, which are reported separately (`cache_read_input_tokens`, `cache_creation_input_tokens`). The runner keeps them apart; §8.7's bucket formula should count them (decide in M2 whether cache reads count at full weight).
- With `--tools` set, the CLI still offers one internal tool, `DeferredToolPlaceholder` (`defer_loading: true`, "never call this tool"). Calling it fails (S1.5). Harmless, but tests that compare the offered tool list must ignore it.
- `--system-prompt` replaces Claude Code's coding prompt. What remains before ours is a one-line SDK identity line. Good: no coding instructions, fewer tokens.
- A failed login shows up as a `result` line with `subtype: "success"` **and** `is_error: true`. The parser treats `is_error` as authoritative.
- A tool the model requested but that was then denied first appears as a `tool_use` block. The parser emits `run.tool_call` only for tools on the allowlist; anything else becomes `run.tool_refused`. A call that a hook blocks is downgraded to `refused` in the final `RunResult.toolCalls`.

### Not yet confirmed (needs the live run)

- **How a subscription usage limit is reported.** It cannot be forced. The parser recognises `usage limit reached|<epoch>` and plain wording ("hit your limit") and maps them to `usage_limit` with a reset time when given; unknown wording falls back to `error`. If `pnpm spike:live` ever hits a limit, its output is the evidence to tighten this.
- Real token counts for a web-search run (L3 in `spike:live`).

## Live run on Windows (Dec 9, 2026)

`pnpm check`, `pnpm spike:cli` (12 of 12), `pnpm spike:live` and `pnpm demo` were run on the owner's Windows machine (Node 24.21, Claude Code 2.1.339, logged in). The contract results match Linux exactly, including the hook quoting with `C:\Program Files\nodejs\node.exe`.

| Step | Result |
| --- | --- |
| L1 no tools | ok, 3.0 s; 2 input / 64 output tokens, 926 cache write |
| L2 asked to run a shell command, empty allowlist | ok, 4.6 s; no tool calls; the model said it has no shell; nothing created |
| L3 web search | ok, 16.9 s, 3 turns, 2 WebSearch calls; 6 in / 731 out, 4,897 cache read, 4,131 cache write |
| Demo (Wren, standard tier, WebSearch) | ok, 15.2 s; one search; sourced answer (Merriam-Webster); 4 in / 692 out, 1,953 cache read, 3,092 cache write; **0.85 buckets** |
| Usage limit | not hit; wording still unconfirmed |

**Most input tokens arrive as cache reads and writes, not `input_tokens`.** On real runs `input_tokens` is single digits. The §8.7 bucket formula must count cache tokens, or every estimate will be far too low. The demo already does; the M2 estimator must too (decide the weight for cache reads then).

The demo's model noticed an instruction-like line inside search results and declined to follow it, which is the behaviour §10 assumes. That is a good sign but no substitute for the structural controls.

## Spike 2: connector read on the user's login

**Status: partly answered.**

What is already proven: a headless run reads through a connector exposed as an MCP server and only the allowed tool runs (S1.3).

What the live run on Windows showed:

- With `--strict-mcp-config`: no servers, no connector tools (as expected).
- Without it: 12 MCP servers, all from an installed plugin (`plugin:marketing:*`): ten `needs-auth`, two `failed`. **No claude.ai connectors appeared, and no connector tool was callable**, so L5 could not run.

So either claude.ai connectors are not loaded into headless `claude -p` runs, or this account has none connected. To finish spike 2: connect one connector (for example Gmail or Google Calendar) in claude.ai or authenticate one of the plugin's servers, then run `pnpm spike:live --connector-tool <name>` with a read-only tool from L4's list. Until then, M4 should assume connectors may have to be configured for Tilth explicitly (passed with `--mcp-config`), which also lets Tilth keep `--strict-mcp-config`.

What `pnpm spike:live` checks:

- L4: which MCP servers and connector tools a headless run sees with `--strict-mcp-config` (expected: none) and without it (expected: your claude.ai connectors, named like `mcp__claude_ai_<Name>__<tool>`, plus servers from `~/.claude.json`).
- L5, with `--connector-tool <name>` picked from L4's list: one read call through that connector, with token usage.

The question it settles for M4: whether Tilth can keep `--strict-mcp-config` and pass connectors explicitly, or must run non-strict to reach claude.ai connectors (in which case the `dontAsk` + `--allowedTools` layer is what stops unlisted connector tools; S1.3 shows that layer works).

## Spike 3: argument-level blocking with a hook

**Answer: yes.** A `PreToolUse` hook passed with `--settings` (still honoured with `--setting-sources ""`) can compare a tool call's arguments with the frozen, approved payload and block any difference. The connector never receives a blocked call.

The guard (`spikes/stall-guard.mjs`, about 30 lines) reads the hook input on stdin, compares the tool name and the SHA-256 of the canonical JSON of the arguments with the frozen payload, and allows exactly one call.

| ID | Scenario | Result |
| --- | --- | --- |
| S3.1 | Send with a changed recipient | Blocked. Server received nothing. The model sees `Tilth Stall guard blocked this call: arguments differ from the approved payload`. |
| S3.2 | Send with the exact payload (keys in a different order) | Allowed; executed once with exactly the approved arguments. |
| S3.3 | Two identical sends | First executed, second blocked ("already made"). |
| S3.4 | Guard throws an exception | Blocked: the guard catches everything and exits 2. |
| S3.5 | *Observation:* a hook that **exits 1** | **Not blocked. The call goes through.** |
| S3.6 | *Observation:* a hook that **times out** | **Not blocked. The call goes through** (2 s timeout, call executed after it). |

### What the caveats mean

The CLI treats only exit code 2 (or an explicit JSON `deny`) as a block. Any other failure of the hook is "non-blocking", so the tool runs. For a security control that is fail-open. The guard handles its own errors (S3.4), but two things it cannot handle by itself:

1. **Timeouts.** If the machine stalls past the hook timeout, the call proceeds. The guard does only local hashing (milliseconds), so with a generous timeout (60 s) this needs a badly stuck machine, but it is not impossible.
2. **Hooks switched off by policy.** On a managed machine, an administrator setting such as `disableAllHooks` or "managed hooks only" would silently drop Tilth's guard.

### §8.8 decision (chosen Dec 9, 2026)

**Use the hook as the primary control, and add two cheap layers instead of the weaker fallback:**

1. **Guard fails closed** on every error it can see (done) and runs with a 60 s timeout.
2. **After-the-fact check on every commit run** (this was the §8.8 fallback; keep it as a second layer): the runner already captures each `tool_use` with its argument digest. If the commit run's actual call differs from the frozen payload, or more than one write call happens, the job stops and the user sees a prominent "the action may not match what you approved" alert.
3. **Startup canary:** before the first commit run after start-up (and whenever the CLI version changes), run S3.1 against the installed CLI with the fake API. If the guard does not block, Market Stalls are switched to "draft only" and the user is told why. This also covers hooks disabled by policy and future CLI changes (risk R1).

A stronger option exists for later: route write connectors that Tilth configures itself through a small Tilth MCP proxy that forwards only the frozen payload. That fails closed by construction, but it cannot cover claude.ai connectors (they live on Anthropic's side), and it adds about 3 to 4 days to M4. Not proposed for v1 unless you want it.

**Decision:** hook plus the two safety layers above (options 1 to 3). The Tilth MCP proxy is not planned for v1.

## Spike 4: orthographic grid at 60 fps

`packages/web`: Vite 8, React 19, react-three-fiber 9, three 0.187. A 16 × 12 grid of instanced tiles (one draw call), a classic isometric orthographic camera (45° around, 35.26° down), and one clickable box (the "barn") that highlights on hover and toggles selection on click.

Measured with `pnpm --filter @tilth/web spike:fps` (headless Chromium, 1280 × 720, 10 one-second samples):

| Renderer | Median fps | Min fps | Click registered |
| --- | --- | --- | --- |
| SwiftShader (software, no GPU) | 60.0 | 55.8 | yes |

60 fps on a software renderer means a real integrated GPU has a lot of headroom; the M6 target (50 fps with 24 buildings and 9 farmhands) is the real test. The production bundle is 1.1 MB (311 KB gzipped), almost all three.js; fine for a local app.

![Spike 4 grid](img/spike4-grid.png)

## Other findings worth knowing

- **TypeScript 6.0, not 7.** TypeScript 7 (the native compiler) is out, but `typescript-eslint` supports only `<6.1`. The workspace pins `~6.0.3`; revisit when typescript-eslint supports 7.
- **No login in this build container.** `claude -p` reported `Authentication error` here, which is also how the runner's error path was checked against real CLI output (fixture `auth-error.jsonl`).
- **Nested sessions.** Running the runner from inside another Claude Code session works when the child gets a clean environment (the contract harness passes only `HOME`, `PATH` and the fake API settings). The server will do the same in M1.
