# M3 overview: build your own farm

Dec 9, 2026 · Orange marks a safety check, blue a channel. Design: [design.md](design.md) §5.3, §7 and §11.

Build mode lets you lay out your own farm: place buildings, connect them with paths, set each one up in a side panel, see problems as you go, walk the fields for free with the mock runner, and save the result as a Blueprint. Everything works from the keyboard as well as the mouse. Buildings are still placeholder boxes until M6.

![Build mode: the palette on the left, the farm in the middle with a Seed Shed, two Plots, a Long Table, an Inspector's Hut and a Barn joined by brown paths, and on the right the Walk the fields panel after a dry run: 5 agent runs in 5 waves, 0 tokens, 76 ms, every run in wave order and where each note would land.](img/m3-app.png)

## Try it

```sh
pnpm start:mock    # build and walk the fields for free
pnpm start         # Start runs your farm on your Claude login
```

Click **Build** in the task bar. A new farm starts with a Seed Shed; the Farmhouse, Notice Board and Water Tank are fixed tiles. The hint bar under the farm tells a first-time builder what to do next, step by step, until the farm can start. Your draft is kept in the browser, so a reload doesn't lose it.

To change a starter, pick it in Run mode and press **Edit**: you get your own copy ("Huddle (copy)"), because the six starters are read-only.

## Keys

| Key | Does |
| --- | --- |
| Arrows | Move the cursor. The building under the cursor is the selected one |
| Shift + arrows | Move the selected building |
| 1–6 | Pick a building from the palette, then Enter places it (in a chooser, 1–9 pick a way) |
| C, then a target and Enter | Connect from the selected building. From a Rain Gauge, C starts its retry channel |
| E or Enter on a building | Open its side panel. Esc comes back to the farm |
| Delete / Backspace | Remove the selected building and its paths |
| T | Tidy: each wave in its own column |
| V | Toggle the plan view (a flat SVG map with a table of nodes) |
| D | Walk the fields (dry run) |
| N | Jump to the next problem |
| Ctrl+Z, Ctrl+Shift+Z or Ctrl+Y | Undo, redo (100 steps) |
| Ctrl+S | Save as Blueprint |
| ? | Show all keys |

With the mouse: drag from the palette to place, drag a building to move it, drag from a building's port (the small ball) to another building to connect, or click the port and then the target.

## One edit, start to finish

![A key press or mouse action becomes an editor command. The reducer applies a pure layout edit from the shared package, where connect checks refuse a backwards path. The new layout goes on the undo history. The browser compiles it with the same validator the server uses, drawing scarecrows and turning Start on or off. The server estimate follows. On Start the server checks again and the job keeps its own copy.](img/m3-edit.svg)

Every edit is a pure function in `packages/shared/src/editor.ts` that takes a layout and returns a new one, so mouse and keyboard share the same commands and undo can give back the exact JSON. An edit that changes nothing doesn't use up an undo step.

The browser runs the same `compile()` (rules V01–V18) that the server runs, plus a check for building types the engine can't run yet. A building with an error gets a scarecrow; one with only a warning gets a crow. **Start** stays disabled while any error remains, and its tooltip names the first one. When you press Start the server checks the layout again with its own farmhand roster before it creates the job.

## Connecting

![Pick a source and a target. From a Rain Gauge's retry port the edge is a blue channel, allowed only back to a Plot or Long Table before the gauge, one per gauge. Any other edge is a brown path, refused if it would point backwards, if the target's input is full, or if a Long Table seat would not come from a Plot. When there is more than one way to connect, a chooser lists them and Enter takes the first.](img/m3-connect.svg)

![The plan view of the same farm: a flat grid with the Seed Shed, two Plots, the Long Table, the Inspector's Hut and the Barn as labelled squares joined by brown arrows that all point to the right, the Barn selected by the cursor, and a table of buildings with their kind, wave and status below.](img/m3-plan-view.png)

Paths always point forward. A path whose target already comes before its source can't be drawn at all, and the hint bar says why. The only way back is a Rain Gauge's retry channel. Valid targets glow while you connect.

## The side panel

Each building type has its own panel: farmhand and prompt for Plots, the angle for Inspector's Huts, rounds and seats for the Long Table, the merge style for the Barn, and the rule, passes and give-up policy for the Rain Gauge. With no building selected, the panel shows the farm's name, description, run and bucket limits and a list of problems.

The Rain Gauge rule is built from dropdowns only: pick a field (score, verdict, blocking issues, words, pass), an operator and a value, up to four clauses joined by "all" or "any". Every combination the dropdowns allow is a valid rule; a unit test tries them all.

## Walk the fields

![The browser sends the layout and gauge choices. The server builds a throwaway farm: a temp Brain with a copy of the farmhands and farm rules, an in-memory database and a mock runner with zero usage. Rain Gauges follow your choice. The real wave engine runs the job and the answer lists each run in wave order, where notes land, how the job ends and the real estimate. Then the temp farm is deleted.](img/m3-dry-run.svg)

The dry run uses the real engine, so it shows exactly the waves, loops and notes a real job would have. You choose how each Rain Gauge behaves: pass on the first try, pass on pass 2, 3 or 4, or never pass (to see the give-up policy). The steps button colours the farm wave by wave. Each Plot leaves a canned note for the next farmhand downstream, so you can see where notes would be read. A 12-building farm walks in well under a second, and your Brain, database and real runner are never touched.

## Blueprints

**Save as Blueprint** writes `Brain/Blueprints/<id>.json`. Saving again with the same name replaces the file in one step. The Blueprints tab lists starters and your saved ones; you can open, duplicate or remove them. Removing moves the file to `Blueprints/_removed/` instead of deleting it. A saved Blueprint reloads to the same layout hash, which ignores positions and labels and covers everything that changes how the farm runs. Saved Blueprints show up in Run mode's picker under "Saved".

## Choices worth knowing

| Choice | Why |
| --- | --- |
| V toggles the plan view, not Tab | Tab must keep moving focus between the farm, the panel and the toolbar for keyboard users |
| Shift + arrows move a building | Plain arrows move the cursor; there's no separate "pick up" mode to remember |
| The selected building is the one under the cursor | One idea instead of two (cursor and selection) for keyboard building |
| A new farm starts with a Seed Shed | Every farm needs exactly one, and it saves the first step |
| Starters are read-only; Edit makes a copy | Your changes can't break the six starters, and an update to them can't overwrite your work |
| Removed Blueprints go to `_removed/` | Nothing in the Brain is deleted without a way back |
| Crossroads and Market Stall are greyed out | The engine runs them from M4 on; the editor would otherwise let you build a farm that can't start |
| Barn `save_to` isn't in the panel | The engine doesn't apply it yet (Accept still files in `Inbox/`) |
| The draft lives in the browser | It survives a reload. The job gets its own copy of the layout at Start, so later edits don't change a running job |
| The dry run uses a temp farm and gauge choices | It's the real engine with nothing real at stake; gauges can't judge canned pieces, so you decide how they go |

## Tests

260 unit tests (shared 121, server 120, web 19) and 9 Playwright tests in a real browser against the mock server. They cover every M3 acceptance criterion:

- Undo of 100 steps gives back the exact JSON, and redo replays them.
- A property test of 1,000 random edit sequences, half from empty farms and half from duplicated starters, finds zero disagreements between the browser's checks and the server's decision to start. Over 100 of the farms are startable.
- A backwards path can't be drawn, by key or by mouse.
- A 12-building dry run finishes in under 3 seconds with 0 tokens, and never calls the real runner.
- A saved Blueprint reloads to the identical layout hash; replacing, the starter refusal and removal are checked too.
- Keyboard only, from an empty farm: two plots → Long Table → Inspector's Hut → Barn, then a real mock run that delivers. The scripted run takes about 2 seconds; the five-minute first-timer test needs a person.

CI has a new `e2e` job that runs the Playwright suite (`pnpm e2e` locally). `TILTH_MOCK_DELAY_MS` sets how long each mock run takes.

## Live check on Windows

I ran this on DESKTOP-AAVMUH9 with the real CLI on the owner's login, against a throwaway Brain. `pnpm check` and `pnpm build` passed there too, and the browser console showed no errors.

| Check | Result |
| --- | --- |
| Dry run of a custom farm (Split & Merge, renamed) | 5 runs in 3 waves, 3 notes to Foreman, 0 tokens, 78 ms |
| Dry run of Maker + Checkers, gauge "never" | Sent back twice, then `done_partial` with `quality_gate_not_met`, 0 tokens. "Pass 2" gave one send-back |
| Real job on the custom farm | Delivered in 33 s, 5 runs, 6.41 buckets (estimate 7.12–10.66). A sensible 443-word answer with sources |
| Save as Blueprint, restart, remove | Saved with the same hash across a restart; removal moved the file to `_removed/` |
| Save or remove a starter | Both refused with 409 |

One thing turned up and is fixed in this PR: a gauge choice for a gauge that isn't on the farm was ignored without a word. The dry run now returns a warning naming it.
