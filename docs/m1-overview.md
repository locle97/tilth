# M1 overview: one farmhand, one plot

Dec 9, 2026 · Orange marks a safety check. Design: [design.md](design.md) §8.3, §9, §11.

Type a task, watch one farmhand do it, get a note in your Brain folder, then accept it or ask for a revision.

![The Tilth app: a task bar with a farmhand picker, the isometric farm with the Seed Shed, Plot and Barn joined by a path, a capsule farmhand at the barn, and a result panel showing the deliverable with Accept and Revise.](img/m1-app.png)

## Try it

```sh
pnpm install
pnpm start                 # http://127.0.0.1:4747, uses your Claude login
pnpm start:mock            # same app, canned pieces, no CLI and no tokens
pnpm dev                   # API on 4748 + Vite on 4747 with hot reload
```

The Brain defaults to `~/Tilth/Brain` (`--brain <dir>` or `TILTH_BRAIN` to change it) and the database to `~/.tilth/tilth.db`. On first start the farm creates the folder layout, three farmhands in `Hands/` and `Farm/rules.md`. It never touches a file that already exists.

## A job, start to finish

![A task becomes a job. The Seed Shed searches the Brain and loads matching notes. The Plot assembles the prompt from the farmhand file, farm rules, task and notes and runs one claude -p process. The Barn passes the piece through as the deliverable and the job waits. Accept files it in Inbox and Daily; revise sends the note and the last version back to the Plot.](img/m1-job-flow.svg)

- **Seed Shed.** Searches the Brain with SQLite FTS5 for the task's words, loads the top 5 notes (each cut to 1,500 tokens, 8,000 in all) and lists them on the board as "What the farm knew". Jobs/ and Hands/ are not searched, so the farm only learns from your notes and from work you accepted.
- **Plot.** One run of the chosen farmhand. The prompt follows §9.2: role, the farmhand's standing rules, farm-wide rules, the output contract, then the task and notes in fences that their content cannot close. Tools come from the farmhand file and still pass the M0 tool policy (Bash in a file is dropped with a warning on the card).
- **Barn.** Pass-through in M1: the piece becomes the deliverable. The job is now `delivered` (an M1 addition to §8.2) and waits for you.
- **Accept** files the deliverable in `Inbox/<date>-<slug>.md`, adds a line to `Daily/<date>.md`, and marks the job `done`. **`revise: …`** re-runs the Plot with your note and the last version, writes `plot.1.md` and `barn.1.md`, and makes that the deliverable. Earlier versions stay in the folder.

Three starter farmhands: **Wren** (researcher, web search and fetch), **Tansy** (writer, no tools) and **Pip** (summariser, no tools). Each is a markdown file you can edit; the next run picks up the change.

## Saved, streamed and never half-written

![Every state change is one SQLite transaction that updates the row and appends an event. Listeners hear it only after commit; the WebSocket pushes it to the browser, which reconnects with its last seq and gets the gap replayed. Live text goes straight to the socket. Brain writes go to a temp file and are linked into place, never overwriting.](img/m1-persistence.svg)

- **Job board.** The §8.3 tables in SQLite, plus a `revisions` table and the notes index. Every change is one transaction that updates the row and appends to `events`; the UI hears about it only after it commits.
- **Live stream.** `/api/stream` replays events after the seq the browser last saw, then streams. Tool calls are stored by name only, never with their arguments.
- **Brain writes.** Only into `Jobs/`, `Inbox/` and `Daily/`. Paths with `..`, drive letters or links out of the Brain are refused. New files are written to a temp file and hard-linked into place, which fails if the name exists, so nothing is overwritten (a clash becomes `name-2.md`). The one file the farm replaces is its own `_board.md`.

## Restart recovery

![The seed finishes and plot attempt 1 is running when the server is killed. On restart the interrupted run is marked failed, the finished seed is skipped, and plot attempt 2 runs. A plot.md written just before the crash, which no record claims, is replaced rather than duplicated.](img/m1-recovery.svg)

The tricky case is a crash after a file is written but before the database records it. The engine treats a file in the job's own folder that no artifact record claims as left behind by the interrupted run, and replaces it, so a restart never produces `plot-2.md` or a second deliverable. Both cases are covered by tests.

## Token accounting

Real runs report almost all input as cache reads and writes (M0 finding), so every run stores all four counts: fresh input, cache read, cache write and output. Buckets weigh them with the API's price ratios against plain input: cache write 1.25×, cache read 0.1×, output 5× (§8.7). The board and the app show both the raw counts and the buckets. The weights live in one place (`packages/shared/src/buckets.ts`), so M2's estimator can change them without losing data.

## Choices worth knowing

| Choice | Why |
| --- | --- |
| `node:sqlite` instead of better-sqlite3 (§6.2) | Same synchronous API and FTS5, but no native build, which often fails on Windows without a compiler. One file wraps it. |
| New job status `delivered` | Accept "marks the job done", so the job needs a state between "Barn finished" and "done". |
| Accept copies to `Inbox/` | §9.4 sends deliverables with no `save_to` to Inbox. Only accepted work enters search. |
| Retry policy | A crash or timeout retries once after 5 s; a usage limit pauses with Resume; at most 4 attempts per node across retries and restarts. |
| Not yet | The per-install request token (hard rule 6) comes with M4; the WebSocket already refuses other origins and the server binds to 127.0.0.1. Messages and board digests (prompt parts 6–8) come with M2's engine. |

## Tests

97 unit tests on the mock runner and real SQLite and files: the engine path, prompt order and fencing, safe writes and path escapes, the notes index and watcher, Accept, revise, retry, usage-limit pause, cancel, both restart cases, the HTTP API and the WebSocket replay and origin check.

## Live check on Windows

Run on DESKTOP-AAVMUH9 with the real CLI on the owner's login, against a throwaway Brain. `pnpm check` passed there too.

| Check | Result |
| --- | --- |
| Pip summarises the soil notes | Delivered in 5.9 s; loaded `soil.md`; 213 words citing the note; 2 fresh + 1,331 cache-write input, 420 output, 0.38 buckets |
| `revise: make it three bullet points` | Delivered again in 4.7 s as `barn.1.md`, exactly three bullets; first version kept |
| Accept | Filed in `Inbox/`, harvest line in `Daily/2026-12-09.md`, job `done` |
| Wren with web search | 11.1 s, one WebSearch call, sourced paragraph; 3,057 cache read + 4,523 cache write, 0.79 buckets |
| Hard kill during Tansy's plot run, then restart | The `claude` child exited within 3 s (no orphan); on restart attempt 1 was marked interrupted, attempt 2 succeeded, folder has exactly one `plot.md` and one `barn.md` |

Two follow-ups from the run. Tokens spent by an interrupted attempt are lost, because the killed process never reports usage; the board undercounts that job slightly. And search loaded `Farm/rules.md` as a note, which is now excluded since the rules are already in every prompt.
