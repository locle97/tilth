# M3b overview: a crew works toward your goal

Dec 9, 2026 · In the diagrams, orange marks a check and blue a send-back. Design: [design.md](design.md), §5.3 and §11. Model: [crew-model.md](crew-model.md).

M3b replaces M3's building editor with a plan you read like a recipe. You type a goal, pick a crew of farmers (each with one role) and say who does what, step by step. When you press Start the crew walks out of the farmhouse and each farmer works their own row of one goal field. Rows grow from seeds to ripe. When every row is ripe, the lead puts the work together and the field is ready to harvest.

Underneath, nothing about running jobs changed. A plan compiles to the same layout JSON the M2 engine already runs, and all six starters open as plans with the same layout hash they had before.

![The plan editor. At the top is the goal, "Write this week's market newsletter". The crew is Foreman (lead), Wren (Researcher), Tansy (Writer) and Fitch (Fact-checker). Step 1, Research: Wren finds this week's three biggest market stories, and the work goes on to Tansy. Step 2, Draft: Tansy writes the newsletter, and Fitch checks it for facts and sources. It's good enough when it scores 4 or more out of 5; if not, it goes back to Tansy with the fixes, up to 2 times. On the right: "This plan will likely cost 52k – 145k tokens", a green "Ready to start" box, and the starter plans with plain names.](img/m3b-plan.png)

## Try it

```sh
pnpm start:mock    # plan and watch for free, nothing sent to a model
pnpm start         # Start runs the crew on your Claude login
```

Open **Plan**. Either pick a starter (One farmer, Split the work, Pass it along, Make and check, Try three ways, Talk it over) or press **New plan**. Type the goal, add steps and pick who does each one. **Start** turns on once the plan has no problems. Starters are read-only: your first edit makes your own copy, and a note says so. **Ctrl+S** saves the plan under "Your plans".

## The plan

| Step | What it means | How many farmers |
| --- | --- | --- |
| Do the work | Each farmer writes their piece from what the step before handed on | 1 to 4, side by side |
| a check on a step | One to three checkers review the piece against a good-enough rule and send it back with fixes, up to N times | only on a one-farmer step (v1 rule) |
| Talk it over | Everyone from the step before reads everyone's work and revises their own, for 1 to 3 rounds | 2 to 4 in the step before |
| Put it together | The lead combines everything or picks the best and says why. With no instructions, the lead hands a single piece over as it is | the lead |

Problems show up as plain sentences on the step they belong to, for example "Step 1: pick who does this." or "Step 2: Talk it over needs 2 to 4 farmers in the step before it." The readiness box lists them all, and the cost appears once there are none. Costs are always shown in tokens.

![A plan with problems. Step 1 has no farmer yet, and Step 2, Talk it over, has only one farmer before it. Both steps show their problem in red, the readiness box says "Not ready yet" and lists them, and Start is greyed out.](img/m3b-problems.png)

## One plan, one check

![From plan to running job. The browser's plan editor makes a tilth.plan/1 plan. In the shared package, checkPlan first looks for plain problems, then compiles the plan with planToLayout and runs the same V01–V18 validator the server uses, turning engine errors into plain sentences. Not ready lists the problems and keeps Start off. Ready shows the cost and turns Start on. At Start the server runs checkPlan again with its own crew list, then hands the layout to the unchanged M2 wave engine. Starters and saved M3 layouts go the other way through layoutToPlan, and only if they compile back to the same hash.](img/m3b-check.svg)

The browser and the server both decide "can this start?" with the same function, `checkPlan` in `packages/shared/src/plan-edit.ts`. A property test makes 1,000 random edit sequences and POSTs every 25th plan to the server. Browser and server never disagree, and more than 150 of those plans can start.

## How steps become the engine

![Each step kind compiles to engine parts. The goal becomes the seed. Do the work becomes one plot per farmer, fed by the step before. A check adds one hut per checker plus a gauge with the good-enough rule, and a send-back is the gauge's retry channel back to the farmer's plot. Talk it over becomes a long table whose seats are the farmers before it. Put it together becomes the barn, run by the lead.](img/m3b-steps.svg)

These names stay inside the engine (design sections 7–9). The UI never shows them, and an e2e test reads every screen, including labels, titles and placeholders, to make sure none of them gets out. `layoutToPlan` opens a saved M3 layout as a plan only when compiling it back gives the identical layout hash. Anything else opens read-only, with a plain reason.

## Watching the field

![The goal field just after Start. A farmhouse is on the left. Wren's row has ripened, a crate labelled "Wren's work" has gone to Tansy, and Tansy's row is sprouting with "working on draft". Fitch and the Foreman are still seeds. The feed on the right reads: "The crew is heading out to the field", "Research is ready: 67 words", "I'll bring it in once every row is ripe."](img/m3b-watch-start.png)

![A send-back. Fitch said "Not yet (3 of 5): 2 claims have no source. Sending it back." Tansy's row has shrunk to about half and reads "working on draft, 2nd try".](img/m3b-watch-sendback.png)

![The harvest. Every row is ripe, the field has a gold border, the Foreman stands at the end of the field with the basket, and "Open the harvest" is shown. The feed tells the whole story: the first check, the second draft, "Looks good (4 of 5)" and "Harvest is ready: 81 words, used 24k tokens."](img/m3b-harvest.png)

![The life of one row. Seeds while the farmer waits, sprouts when their first run starts, growing as runs finish, ripe when all their work is done. A check's "not yet" shrinks the row. A failed run wilts it. When every row is ripe, the field is ready to harvest.](img/m3b-field.svg)

How fast a row grows depends on how many runs that farmer has in the plan. Retries count too, so a send-back visibly takes growth away and it grows back on the next try. The e2e suite records every growth value the page shows and checks two things: Tansy's row ripens, shrinks, then ripens again, and the order in which rows ripen on screen matches the order of the server's real run finish times. The speed buttons (1×, 4×, skip) only change the animation. **Open the harvest** goes to Results, which has two tabs: Harvest (with Accept and Revise) and Behind the scenes.

![Results, Harvest tab: the newsletter with "Fixed after the check", the line "In your Brain under Jobs/…/", and the Accept and Revise buttons.](img/m3b-results.png)

## Practice run

**Practice run (free)** (or **D**) walks the crew through the plan on canned work with the real engine. It uses no tokens and takes about 0.1 s. For each check you choose when it's happy: on try 1, 2 or 3, or never. The result lists the order of turns and where each farmer's notes would be read.

![The practice run dialog over the plan: Wren researches, Tansy drafts, Fitch checks for facts and sources, Good enough? is satisfied and passes it on, and the lead passes the piece straight through. The notes Wren left are read while doing "Draft", and Tansy's while checking. Used 0 tokens, took 0.1 s.](img/m3b-practice.png)

## Keys

| Key | Does |
| --- | --- |
| ↑ ↓ | Move between steps |
| Enter | Edit the focused step |
| Alt + ↑ ↓ | Move the step |
| Delete | Remove the step |
| Ctrl+Z, Ctrl+Shift+Z or Ctrl+Y | Undo, redo (100 steps; typing within 1.5 s counts as one step) |
| Ctrl+S | Save the plan |
| D | Practice run |

Farmers are picked from labelled selects, and you add another farmer or checker slot with a button. Typing the first letter in a focused select picks that farmer, the way any browser select works.

## Choices worth knowing

| Choice | Why |
| --- | --- |
| A plan is stored as layout JSON in `Brain/Blueprints`, with `meta.crew` for crew members who have no step yet | One file format, so the engine, saved jobs and M3 layouts all keep working |
| Checkers don't get a copy of the step before | A side copy would skip around the checked farmer, which the validator rejects |
| Checkers read the Brain notes the job loaded | Found in the live check: without them a fact check can't check facts against your notes and uses up every send-back |
| Brain search puts your own notes before old harvests in `Inbox/` | Found in the live check: a harvest repeats the task's words, so it outranked the note it was built from |
| A mock check always sends the work back once | So every mock and e2e run shows the send-back |
| Tokens in the UI (1 bucket = 10k tokens) | Buckets stay as the engine's unit; people think in tokens |
| A check only goes on a one-farmer step | v1 rule from the crew model, which keeps a send-back aimed at a single farmer |
| The 3D scene and Build mode are gone | The goal field replaces them; the building editor was the hard part for people |
| Saving a plan doesn't require it to be ready | You can keep a half-done plan; Start and the estimate still refuse it, with the reason |

## Tests

315 unit tests (shared 160, server 148 with 1 skipped, web 7) and 5 Playwright tests in a real browser against the mock server:

- All six starters round-trip from plan to layout to plan with the same hash, and pass `checkPlan`.
- 1,000 random edit sequences produce zero disagreements between browser and server. 100-step undo returns the exact plan.
- Keyboard only, from an empty plan: Wren researches, Tansy drafts and Fitch checks it up to 2 times, then a mock run delivers "Fixed after the check".
- Rows ripen in the order of the real runs, and the send-back shrinks the checked row.
- No building word on any screen: every starter, the practice run, watching, the harvest, results and a plan with problems.
- Saved plans: save, open, edit a starter into a copy, remove.
- A first-timer's path from the in-app hints works end to end. Timing the three minutes needs a real person.

## Live check on Windows

I ran this on your Windows machine with the real CLI and your login, against the throwaway Brain `D:\Coding\tilth-live`. Tests and lint passed there as well, and the browser console showed no errors.

| Check | Result |
| --- | --- |
| Starters | All 6 open as plans with their plain names |
| Estimate for Make and check | 34k–123k tokens, at most 10 turns |
| Practice run, check happy on try 2 | Sent back once, then delivered. 0 tokens, 163 ms |
| Real job: Make and check, about your crop rotation note | Finished partial after about 2 minutes and 148k tokens. Juniper passed it each time, but Fitch could never see your notes, so the work was flagged. This led to the two notes fixes above |
| Real job: custom saved plan (Wren, then Tansy checked by Fitch, then Juniper edits) | Delivered in about 110 s for 102k tokens. Fitch sent it back once, then passed it |
| Plan with a checker not in the crew | Saved, but Start refused it: "Step 2: Fitch checks it but is not in the crew." |

Fixed in this PR after the live check:

- Checkers now see the job's Brain notes.
- Search ranks your own notes above old harvests.
- "Farmhand" no longer appears in what the crew writes, because the prompts now say "farmer".
- The Remove tooltip no longer shows a folder path.
- The practice run no longer shows raw step ids, and no longer repeats the farmer's name.
- Doubled full stops in the feed are gone.
- Fixed the grammar of "once at least 1 piece arrives".
- A plain sentence replaces the `quality_gate_not_met` flag.

One thing is still open: both real jobs used a little more than the high estimate (148k against 123k, and 102k against 97k). Checkers now read the Brain notes as well, so the estimate needs to account for that. This is a job for the M2 estimator, not this PR.
