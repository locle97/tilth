# M2 overview: Blueprints and the wave engine

Dec 9, 2026 · Orange marks a safety check. Design: [design.md](design.md) §7, §8, §11 and Appendix A.

Pick a Blueprint, see what it will cost, and watch several farmhands work in waves: side by side, in a relay, in a review loop or around the Long Table. A budget cap stops the farm before it overspends.

![The Tilth app running Maker + Checkers: the task bar with a Blueprint picker and an estimate line, the farm drawn from the layout with Seed Shed, Maker plot, two Inspector Huts, a Rain Gauge, a blue retry channel back to the maker and the Barn, a status lamp on each building, four farmhand capsules, and the Notice Board listing each run with its wave, pass and buckets.](img/m2-app.png)

## Try it

```sh
pnpm start:mock    # canned pieces, no tokens: try every Blueprint for free
pnpm start         # the real thing on your Claude login
```

Pick a Blueprint in the task bar. The farm shows its layout straight away, and the line under the task bar gives the estimate: low to high buckets, the most runs it could take, what Solo would cost for comparison, and the cap. Click the cap to change it. Jobs whose high estimate is over 30 buckets open the full estimate dialog before they start. **New job** goes back to the Blueprint preview.

## Six starter Blueprints

| Blueprint | What happens | Waves | Runs (typical / worst) |
| --- | --- | --- | --- |
| Solo | One farmhand does the whole job | 2 | 1 / 1 (the Barn passes the piece through) |
| Split & Merge | Three hands each take a part at once; Foreman joins them | 2 | 4 / 4 |
| Relay | Research (Wren), draft (Tansy), edit (Juniper), Foreman finishes | 4 | 4 / 4 |
| Maker + Checkers | Tansy makes it, Juniper and Fitch review it, it goes back until both are satisfied | 4 | 4 / 10 |
| Bake-off | Three hands each try the whole job; Foreman picks the best or blends, and says why | 2 | 4 / 4 |
| Huddle | Three hands draft, then everyone reads everyone's draft and revises once at the Long Table | 3 | 7 / 7 |

Each Blueprint is a `tilth.layout/1` JSON file in `packages/shared/blueprints/`. Three new starter farmhands come with them: **Foreman** (the lead hand who merges and judges), **Juniper** (editor) and **Fitch** (fact-checker, with web search).

## From layout to plan

Before anything runs, the layout goes through the validator (rules V01–V18 from §7.4) and the compiler. The compiler works out:

- **Waves.** A node's wave is one more than the latest wave among its inputs; the Seed Shed is wave 0.
- **Loops.** A Rain Gauge's retry channel and the nodes between its target and itself.
- **Worst-case runs and the estimate.** Every loop is assumed to go the full way for the high figure.
- **The default budget.** 1.5 × the high estimate, at most 100 buckets.

55 test layouts cover every rule, good and bad. The estimator counts cache tokens the way real runs use them: prompt input as a cache write (1.25×), each tool turn as extra cache reads (0.1×), output at 5×. After five real runs of the same farmhand, node type and model tier, the observed median and 90th percentile replace the defaults.

## Waves run side by side

![Split and Merge in three waves. The Seed Shed is wave 0. The three plots run together in wave 1, each holding one of the farm's three slots for agent runs until its tokens are booked. The Barn merges them in wave 2.](img/m2-waves.svg)

The engine runs one wave at a time and starts every node in a wave together. A farm-wide limit (3 by default, at most 4) caps how many farmhands run at once. A run keeps its slot until its tokens are booked, so the budget check for the next run always sees what the last one really cost. All state comes from the database, so a restart picks up exactly where the job stopped, as in M1.

## Review loops

![Maker plus Checkers. Tansy makes the piece; Juniper and Fitch return JSON reviews; the Rain Gauge takes the lowest score, strictest verdict and total blocking issues. Pass goes to the Barn; otherwise a blue channel sends the piece and reviews back to the maker, at most twice more. When passes run out, the policy decides.](img/m2-loop.svg)

- Inspectors answer with a JSON review: a score from 1 to 5, a verdict and a list of issues. A review that doesn't parse gets one fast-tier repair call, then counts as "unknown".
- The Rain Gauge's rule is a small JsonLogic subset over `review.*`, `loop.iteration`, `input.words` and similar. With two inspectors it reads the lowest score, the strictest verdict and the summed blocking count.
- When the passes run out: `pass_with_flag` delivers with a `quality_gate_not_met` flag (a partial result), `halt` fails the job, and `ask_user` pauses so you can accept the work as it is or cancel.

## Notes between farmhands

![A run ends with lines like @pip: check the 2025 prices. Each note goes to the addressee's next run in a later wave, to every later run for @all, or to the Barn as an undelivered note when the addressee has no later run.](img/m2-messages.svg)

Farmhands can leave each other short notes at the end of a piece. The engine takes them out of the piece, so they never reach the deliverable, and the board lists them as "from → to". A note is never delivered inside the wave it was written, which keeps parallel runs independent.

## The budget cap

![Before each agent run: spent plus in-flight high estimates plus this run's high estimate must fit the budget. If it fits, the run starts. If not, the job pauses at the budget cap, and you raise the cap, finish with what exists, or cancel.](img/m2-budget.svg)

"Finish with what exists" skips everything that hasn't run and lets the Barn work with what arrived. In a Relay, a skipped step hands on the newest piece that reached it, so a Relay stopped after Research still delivers Research's work. The result is marked partial and says what is missing.

## When something fails

Each plot has an `on_fail` policy: `halt` (retry once, then fail the job), `skip` (record it as skipped and go on) or `retry_then_skip`. A job that delivers with a missing piece or a quality flag ends in **done_partial**: the result panel lists what is missing, and you can still accept or revise it. The Bake-off uses `skip`, so one failed attempt still gives you a pick between the other two. The Barn names the missing attempt, for example "Attempt B (Pip)".

## Fixed from M1

Tokens spent by a run that was killed were lost, because the CLI never got to report them. The stream parser now adds up the usage reported in each assistant message as it arrives, and the store saves it as the run goes. A killed or failed run keeps what it had used.

## Choices worth knowing

| Choice | Why |
| --- | --- |
| `done_partial` is a resting state like `delivered` | You decide whether a partial result is good enough: Accept and `revise:` work on both |
| The Rain Gauge reads the lowest score and the strictest verdict | With two inspectors, both must be satisfied, which matches the Blueprint's promise |
| `ask_user` resume accepts the work as it is | The only other choices are cancel or another pass, and another pass needs a bigger loop limit, which is an M3 editor change |
| Relay and Maker + Checkers Barns have a piece of their own | That makes the run counts match Appendix A (4 and 4/10); Solo's Barn passes the piece through |
| Revisions get their own number, separate from loop passes | Files are named `<node>[.<pass>][.rev<n>].md`, so Solo's revision is now `barn.rev1.md` (M1's `barn.1.md` jobs migrate) |
| Not yet | The layout's wall-clock limit is not enforced, and Barn `save_to` is not applied (Accept still files in `Inbox/`). The layout editor arrives in M3; the scene is still placeholder boxes until M6 |

## Tests

208 unit tests (shared 103, server 94, web 11) on the mock runner with real SQLite and files. They cover all six Blueprints end to end and every M2 acceptance criterion:

- Split & Merge plots overlapping in time, and the concurrency limit holding.
- A wave-1 note reaching a wave-2 run, and a note for someone with no later run reaching the Barn.
- Maker + Checkers with scores 2 then 5 (two maker runs), and with 2, 2, 2 (three maker runs, flagged, `done_partial`).
- The budget cap: pause, raise and resume; finish early on a Bake-off and on a Relay.
- A Bake-off with a failed attempt, the Long Table, killed-run tokens and the M1 → M2 database migration.

## Live check on Windows

I ran this on DESKTOP-AAVMUH9 with the real CLI on the owner's login, against a throwaway Brain with two notes. `pnpm check` and `pnpm build` passed there too. None of these jobs had a failed run.

| Job | Result |
| --- | --- |
| Split & Merge | Delivered in 18.4 s, 3.08 buckets (estimate 7.12–10.66). The three plots overlapped (0.1 s to 6–11 s), then the Barn ran |
| Maker + Checkers | Delivered in 61.7 s, 7.62 buckets, 10 runs. Fitch scored 3 (revise), so the gauge sent the piece back. On pass 2 both scored 4 and it passed. Every review parsed as JSON |
| Bake-off | Delivered in 15.8 s, 2.09 buckets. The three attempts started together. Foreman picked Attempt A, borrowed C's "which to pick" steer, and said why |
| Relay, cap lowered after Research | Paused after Draft. Finish gave `done_partial` in 29.3 s with "Missing: Edit (Juniper)" |
| Huddle | Delivered in 47.2 s, 7.63 buckets (estimate 7.41–10.44), 9 runs, 5 notes between hands |
| Solo (no Blueprint, Pip) | Delivered in 5.7 s, 0.53 buckets (estimate 0.43–0.57). Accept works on `delivered` and `done_partial` |

The run turned up four things, all fixed in this PR:

- A passing reviewer's leftover note reached the Barn and became a false "not confirmed" warning. The Barn is now told such notes may already be dealt with.
- Raising the cap didn't resume the job. Now it does.
- Steps skipped by finish-early shared a wave step.
- The README's `pnpm start -- …` form fails on pnpm 10.

Multi-hand jobs mostly cost 30–45% of their low estimate, so the defaults are cautious. Observed costs replace them after five real runs of each kind.
