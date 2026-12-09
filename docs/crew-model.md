# Proposal: a crew of farmers, not a farm of buildings

Dec 9, 2026 · Approved by the owner the same day. The design doc ([design.md](design.md) §1, §4, §5, §7.0, §11 M3b) now follows this model.

**In one line:** you give Tilth a goal, and a crew of farmers works on it together, step by step, handing work to each other and checking each other's work, until the lead brings you the result. You edit *who does what, in which order*. You no longer place buildings and wire ports.

## Why change

M3's Build mode asks you to learn nine building types (Seed Shed, Plot, Inspector's Hut, Rain Gauge, Long Table, Barn, Crossroads, Market Stall, plus the fixed tiles), ports, brown paths versus blue channels, waves and buckets before you can say something simple like "Wren researches, Tansy writes, Fitch checks it". The farm words hide what is going on instead of explaining it. Tilth is a workflow tool, so the thing you shape should be the **team and its steps**, and the farm should be where you *watch* them work.

## The new mental model

Five ideas, all in plain words:

| Idea | What it means |
| --- | --- |
| **Goal** | What you want done, in your own words |
| **Farmer** | A teammate with a name and a role (Wren, researcher). Same agents as today's farmhands |
| **Crew** | The farmers on this job. One of them is the **lead**, who finishes the work |
| **Step** | One piece of the plan: who does it and what to do. Several farmers in one step work side by side |
| **Check** | A farmer reviews a step's work. If it isn't good enough, it goes back with the fixes, up to N times |

A **plan** is just the goal, the crew and the steps in order. Each step automatically hands its work to the next one. Farmers can leave each other notes, which you read as "what the crew is saying".

Step kinds, as you'd say them:

- **Do the work** (one or more farmers)
- **Talk it over** (everyone reads everyone's work and revises once)
- **Decide which way** (the lead picks a branch; M4)
- **Ask me before sending** (you see the exact email or post and approve it; M4)
- **Put it together** (always last: the lead combines the work, or picks the best)

## What it looks like

### Planning a job

![The plan screen: the goal at the top, the crew as name chips (Wren researcher, Tansy writer, Fitch fact-checker, Foreman lead), then three numbered steps: Research by Wren, Draft by Tansy with "Fitch checks it, sends it back up to 2 times", and Put it together by Foreman. A greyed fourth step, Ask me before sending, arrives in M4. On the right, the cost in tokens, a ready-to-start check and the six starter plans in plain names.](img/crew-plan.png)

The editor is a list you read top to bottom, like a recipe. No grid, no palette, no ports, no Tidy. Adding a check is a line on the step, not two buildings and a blue channel. Problems show as a sentence on the step ("Step 2 has no farmer"), not as scarecrows.

### Watching the crew work

The goal is **one field**. The crew walks out of the farmhouse, and each farmer works their own row: their role, their part of the job. The field grows as the work gets done, and when every row is ripe the lead combines it all and the field is ready to harvest.

![The watch screen while working: a sign over one big field reads "Write this week's market newsletter, 55% grown". The field has four rows, one per farmer. Wren's row (researcher) is ripe: done, the brief. Tansy's row (writer) is half grown: drafting, second try, with a bubble "fixing 2 claims…" and a crate (Wren's brief) beside it. Fitch's row (fact-checker) has sprouts, with an arrow to Tansy: checking Tansy's row. The Foreman's row (lead) is still seeds, and the Foreman is walking out of the farmhouse on the path. On the right, "What the crew is saying" tells the story in sentences.](img/crew-watch.png)

![The same field when finished: every row is ripe and golden, the sign reads "Ready to harvest", the Foreman stands at the field's edge with a basket saying "harvest is ready!", the other farmers head home, and an "Open the harvest" button opens the result. The feed ends with "Foreman → you: Harvest is ready: 520 words, 3 sources, used 68k tokens."](img/crew-harvest.png)

How the picture maps to what's really happening:

| You see | It means |
| --- | --- |
| The field and its sign | Your goal, with overall progress |
| Farmers leaving the farmhouse | The crew starting the job (the farmhouse also holds your notes) |
| One row per farmer | That farmer's part of the job, in their role |
| A row growing from seeds to ripe | Waiting, working, done |
| A crate carried between rows | One farmer handing work to another |
| A checker pointing at a row, which shrinks back | A check that sent the work back for fixes |
| The whole field ripe, the lead with a basket | Everything combined; your result is ready |

You never build the field by hand: it is drawn from the plan. The feed on the right tells the same story in sentences, which is what makes it feel like a team.

## The six starters, renamed by what they do

All six of today's Blueprints fit the step model exactly:

| Today | New name | As steps |
| --- | --- | --- |
| Solo | **One farmer** | 1 step, one farmer; the lead passes it through |
| Split & Merge | **Split the work** | 1 step with three farmers on different parts → lead puts it together |
| Relay | **Pass it along** | Research → Draft → Edit → lead finishes |
| Maker + Checkers | **Make and check** | Draft, checked by Juniper and Fitch, sent back up to 2 times → lead |
| Bake-off | **Try three ways** | 1 step with three farmers on the whole goal → lead picks the best and says why |
| Huddle | **Talk it over** | 1 step with three farmers → talk it over once → lead puts it together |

## Same engine underneath

![Left, the plan you edit: Goal, 1 Research by Wren, 2 Draft by Tansy checked by Fitch up to 2 times, 3 Put it together by Foreman. An arrow labelled planToLayout() points right to the generated layout: seed, plot (wren), plot (tansy), hut (fitch), gauge, barn (foreman), with a blue channel from the gauge back to Tansy's plot, max 2. The validator, compiler, waves, budget, dry run and Blueprint files are unchanged from M2 and M3.](img/crew-flow.png)

This is a new layer on top, not a rewrite. A small pure function, `planToLayout()`, turns a plan into the `tilth.layout/1` JSON the M2 engine already runs. Each step becomes one wave, so waves, the concurrency limit, notes between farmers, review loops, failure policies, partial results, the budget cap, restart recovery and the dry run all keep working as tested. Positions are generated, so the existing 3D scene can draw any plan.

![A table mapping each current term to the new one and to what the engine still runs. Seed Shed becomes Goal; a farmhand on a Plot becomes a farmer doing a step; plots in one wave become farmers side by side in one step; brown paths become "hands it to"; Inspector's Hut plus Rain Gauge plus channel become "X checks it, send back up to N times"; Long Table becomes Talk it over; Barn becomes the lead putting it together or picking the best; Crossroads becomes Decide which way; Market Stall becomes Ask me before sending; Notice Board becomes What the crew is saying; Blueprint becomes Plan; water and buckets become a spending limit in tokens; Walk the fields becomes Practice run; scarecrows become plain messages; palette, ports, grid and Tidy are gone from the editor.](img/crew-map.png)

## What we give up

- **Fine wiring.** Today you can send Plot A's work to Plot C but not to Plot D. In the step model, a step sees all of the previous step's work. That covers every starter and every job in the design doc. Hand-written layouts that don't fit still run; they just open read-only in the plan view.
- **Checking one farmer inside a busy step.** A check reviews the whole step's work. If you want only Tansy checked, put Tansy in her own step.
- **Building as a game.** Unlocks of buildings go away, since there is nothing to unlock. The game layer in M6 becomes the farm you watch, farmers' experience and habits, and the results log.

## What changes in the plan

| Milestone | Change |
| --- | --- |
| **M3 (done)** | Kept: validator, compiler, undo/redo, dry run, Blueprint save/load, plan view, tests. Replaced: the grid editor, palette, port wiring and per-building panels |
| **New: M3b, Crew plans (about 1.5–2 weeks)** | `Plan` type and `planToLayout()` in `shared` with round-trip tests on all six starters; the plan editor (goal, crew, steps, checks) with keyboard support; the watch view drawn from the plan with the crew feed; plain words across the UI; costs shown in tokens (buckets stay internal); the 1,000-sequence property test moves to plan edits |
| **M4** | Crossroads ships as **Decide which way**, the Market Stall as **Ask me before sending**. The approval protocol and its security tests don't change |
| **M5** | The Foreman's sketch becomes **the lead suggests a plan** for your goal. Easier for the model: a short list of steps instead of a graph. "Ghost tiles" become a suggested plan you can edit. Learned rules show as "things Wren remembers" |
| **M6** | Watch view art: the goal field, farmers walking out of the farmhouse to their rows, crops growing to harvest, the schedule (was Almanac), results log. Building unlocks and most ribbons dropped. Work mode is nearly free, because the plan list already is the plain view |
| **M7** | Docs explain crews and steps instead of a building reference |
| **M8** | The Workshop becomes a **Builder** farmer who works on code in a sandbox, as one step kind |



## Decided

1. **The crew model replaces building placement.** M3b, Crew plans and the goal field, comes before M4.
2. **The watch view is one goal field with a row per farmer**, the owner's idea: the crew walks out of the farmhouse, each farmer tends their own row, the rows grow as the work gets done, and the field is harvested when everything is ripe.
3. **The Foreman keeps its name** and shows "lead" as its role.
