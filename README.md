# Tilth

A farm-style app where AI farmhands do real work on your own Claude login, and where you build the workflow by laying out the farm. Design: [docs/design.md](docs/design.md). M0 overview with diagrams: [docs/m0-overview.md](docs/m0-overview.md). Spike findings: [docs/spikes.md](docs/spikes.md).

Status: **M0 (foundations and spikes)**.

## Layout

| Package | What |
| --- | --- |
| `packages/shared` | Types and rules used by both sides: the `AgentRunner` contract, the tool policy (hard rule 1) |
| `packages/server` | Node server. For now: `MockRunner`, `ClaudeCodeRunner`, the demo script and the CLI spikes |
| `packages/web` | Browser app (Vite, React, react-three-fiber). For now: the spike 4 farm grid |

## Getting started

Needs Node 22.12+ and pnpm 10 (`corepack enable`).

```sh
pnpm install
pnpm test          # all unit tests
pnpm check         # lint + typecheck + tests
pnpm --filter @tilth/web dev   # farm grid at http://127.0.0.1:4747
```

### Talk to a real farmhand

Needs the [Claude Code CLI](https://code.claude.com/docs) installed and logged in.

```sh
pnpm demo "What does 'tilth' mean in farming?"   # Wren answers with web search; prints tokens and tool calls
pnpm demo --mock "anything"                      # same output shape, no CLI, no tokens
```

### Spikes

```sh
pnpm spike:cli     # spikes 1 and 3 against the real CLI and a fake API (no login, no tokens)
pnpm spike:live    # spikes on your login (a few short runs); see docs/spikes.md
```
