# Tilth

A farm-style app where AI farmhands do real work on your own Claude login, and where you build the workflow by laying out the farm. Design: [docs/design.md](docs/design.md). Overviews with diagrams: [M0](docs/m0-overview.md), [M1](docs/m1-overview.md), [M2](docs/m2-overview.md). Spike findings: [docs/spikes.md](docs/spikes.md).

Status: **M2 (Blueprints and the wave engine)**: pick one of six starter Blueprints, see the estimate, and watch several farmhands work in waves, with loops, notes between farmhands and a budget cap.

## Layout

| Package | What |
| --- | --- |
| `packages/shared` | Types and rules used by both sides: the `AgentRunner` contract, the tool policy (hard rule 1), the layout schema, validator, compiler and estimator, and the starter Blueprints |
| `packages/server` | Node server: job board (SQLite), Brain service, farmhands and prompts, the wave engine, HTTP + WebSocket API, runners, spikes |
| `packages/web` | Browser app (Vite, React, react-three-fiber): task bar, farm scene, result and Notice Board panels |

## Getting started

Needs Node 22.12+ and pnpm 10 (`corepack enable`).

```sh
pnpm install
pnpm test          # all unit tests
pnpm check         # lint + typecheck + tests
pnpm start         # the app at http://127.0.0.1:4747 on your Claude login
pnpm start:mock    # the same app with canned pieces: no CLI, no tokens
pnpm dev           # API on 4748 + Vite with hot reload on 4747
```

Options for `pnpm start` (append them directly, without `--`: pnpm 10 passes a `--` through and the server rejects it): `--brain <dir>` (default `~/Tilth/Brain`, or `TILTH_BRAIN`), `--data <dir>` (default `~/.tilth`), `--port <n>`, `--mock`, `--claude <path to CLI>`.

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
