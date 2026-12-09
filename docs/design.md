# Tilth — a crew of AI farmers: design document

Dec 9, 2026 · @Loc Le Phat

Tilth is an original, farm-themed app where a crew of AI farmers works together on your goals, on your own Claude login: you brief the crew in plain steps and watch them work one field until it is ready to harvest. It takes about 22.5–28.5 weeks for one developer, across nine milestones (M0–M7 plus M3b). A further milestone, M8, is the planned v2 follow-on: a sandboxed Workshop that can change code in one imported repository.

## Working name and assumptions

**Working name: "Tilth"** (the condition of well-worked soil). Alternatives: **Longacre**, **Furrow & Fold**, **Greenhand**. None has had a trademark or domain check; do one before anything is published.

Assumptions used throughout (not yet decided; see Open questions):

| # | Assumption |
| --- | --- |
| A1 | Personal-first, but it may become a product. All code, art, names and copy are therefore original. |
| A2 | A web app served locally (`http://localhost:4747`), single user, no accounts, no cloud component. |
| A3 | Agents run on the user's own Claude login through headless Claude Code (`claude -p`). An Anthropic API key is a second, optional backend. |
| A4 | Agents may read freely (web search, read-only connector tools). Anything that sends, posts, pays or deletes needs explicit user approval, every time. |
| A5 | One developer, roughly full-time, with coding-agent assistance. Estimates are in ideal weeks. |

**Clean-room rule.** The inspiration is the general idea of AI agents working in a stylized 3D world. The reference project's licence and terms forbid reuse, so nobody working on Tilth copies its code, assets, prompts, names, department or agent rosters, or UI text. This document was written from a behavioural description only. Do not open the reference repository while implementing.

## 1. Summary and vision

Tilth is a small farm that runs on your desk, where a crew of AI farmers works together on your goals. You give the farm a goal in plain language ("write this week's market newsletter", "should we raise the Pro price?"), pick or adjust a crew, and the farmers do it: each has a role, they hand work to each other, check each other's work, and the lead brings the result in as a harvest.

What makes Tilth different from a chat window is that **you shape the team, not a diagram**. A plan is the goal, the crew and the steps in order: who does what, who checks it, and who puts it together at the end. You read it top to bottom like a recipe. Under the hood each plan compiles to a validated graph that the wave engine runs, but you never draw that graph. While the crew works, you watch one field (your goal) where each farmer tends their own row; the rows grow as the work gets done, and when the whole field is ripe it is ready to harvest. Nothing leaves the farm without your OK: a step called "Ask me before sending" always stops for your approval first.

Three principles:

1. **Planning work should feel like briefing a team, not like wiring a machine.** Goal, crew, steps, checks, in plain words. The six team patterns are starter plans, and anything else is a few steps away.
2. **The farm tells the truth.** Every element of the picture maps to a real quantity: a row's growth is that farmer's progress, the field's ripeness is the job's progress, a check that sends work back is a real review, the spending meter is tokens. Nothing is decorative scorekeeping.
3. **The farm never acts behind your back.** Read freely, write to the Brain, and stop at "Ask me before sending".

**Vocabulary.** The words people see are plain (goal, farmer, crew, step, check, lead, harvest). Sections 7 to 9 describe the engine and keep its internal node names (`seed_shed`, `plot`, `inspector_hut`, `rain_gauge`, `long_table`, `barn`, `crossroads`, `market_stall`), because they are the stored `tilth.layout/1` format that M2 and M3 built. Those names never appear in the UI. Section 7.0 shows how a plan becomes a layout. The crew model replaced a building-placement editor on 2026-12-09; see [crew-model.md](crew-model.md) for the reasoning and mockups.

## 2. Goals and non-goals

| # | Goal | How we will know |
| --- | --- | --- |
| G1 | Any team workflow can be described as a goal, a crew and plain steps | A user builds a plan not in the starter set and runs it without editing JSON or drawing a graph |
| G2 | Plans compile to a validated, bounded graph | The validator rejects every unbounded loop and ungated outbound action in the test corpus |
| G3 | Real back-and-forth between farmers, not just notes read at the end | Notes are delivered between steps; "Talk it over" gives a full read-and-revise round |
| G4 | The lead can suggest a plan for a goal | A suggested plan that the user starts, edits or scraps |
| G5 | Costs are visible before and during a job | Estimate shown before start; hard budget cap enforced by the engine |
| G6 | Everything is inspectable and resumable | Kill the server mid-job, restart, and the job resumes from the last finished node |
| G7 | A work mode with no game flourishes | Same features, a plain table instead of the field, no animation dependency |

**Non-goals for v1:**

- **No code execution or file access for agents.** No Bash, no file tools. Farmers get web search and connector tools only. (v2 lifts this for Workshop runs only, inside a sandbox, and still without Bash: see M8.)
- **No multi-user or cloud hosting.** One person, one machine.
- **No general-purpose automation platform.** No webhooks, arbitrary HTTP nodes or custom code nodes. There are six step kinds. (v2 adds a seventh, Build code in the Workshop: see M8.)
- **No real-time agent chat.** Agents talk at wave boundaries. Free-running conversation between processes is expensive and hard to bound.
- **No game economy.** No currency, shop, streaks, timers or decay.
- **No giant roster.** Eight farmers and a Foreman (the default lead) to start.

## 3. Users and core use cases

**Primary user:** a solo operator (founder, consultant, analyst, writer) who already pays for Claude, has a few connectors set up (mail, calendar, docs, a tracker), and repeats the same five to ten kinds of knowledge job every week.

**Secondary user (later):** a small team that shares plans as JSON files.

### 3.1 Job A: weekly market newsletter (pass it along, with a check)

Plan: 1 Research (Wren) → 2 Draft (Tansy), checked by Fitch for facts, sent back up to 2 times → 3 Put it together (Foreman) → 4 Ask me before sending.

1. Monday 07:30, the schedule starts the repeating job "Weekly newsletter". The goal loads the task text, `Newsletter/style-guide.md` and the five Brain notes that best match the task.
2. Wren searches the web and reads the user's saved-links connector. Output: a sourced brief, about 600 words, handed to Tansy (a crate carried to her row).
3. Tansy drafts the newsletter from the brief and the style guide.
4. Fitch checks every claim against Wren's sources and returns `{"score": 3, "verdict": "revise", "issues": [...]}`.
5. The check's "good enough" rule is `review.score >= 4`. It fails, so the draft goes back to Tansy with the issues, and her row shrinks back a stage. The check allows 2 send-backs. The second review scores 4. Pass.
6. The Foreman puts it together: the final text and a subject line.
7. "Ask me before sending" prepares the exact payload (recipient list, subject, body) and rings the bell. The user reads it, edits one sentence, and approves. Only then is the mail connector's send tool called, with exactly the approved payload.
8. The deliverable, the brief and the review are filed in `Brain/Jobs/2026-12-14-weekly-newsletter/`.

Estimated cost shown before start: 6 to 8 farmer turns, 280k to 400k tokens (see 8.7).

### 3.2 Job B: pricing decision (try three ways)

Plan: 1 one step with three farmers working side by side → 2 Put it together, picking the best. No "Ask me before sending"; the result stays on the farm.

1. Task: "Should we raise Pro from $29 to $39? Recommend, with risks."
2. Three farmers work independently with different briefs: Bram (unit economics, from the metrics connector), Wren (competitor pricing, from the web), Sorrel (customer-reaction scenarios, from support tickets). `board` access is `inputs` for all three so they cannot see each other's work.
3. The lead gets three attempts and picks the best (`pick_or_blend`): the Foreman states which attempt it prefers, why, and what it took from the others. The memo includes a short "where the attempts disagreed" section.
4. The user types `revise: always give the break-even churn number`. Tilth proposes a standing rule for Bram; the user confirms (see 9.3).

Because this is three parallel runs on the deep tier, the estimate dialog appears before start.

### 3.3 Job C: product launch (custom plan with Decide which way and Talk it over)

1. Task: "Prepare the launch of feature X for next Tuesday."
2. Step 1 is **Decide which way**: the lead classifies the launch as `minor` or `major` from the task and the linked spec in the Brain.
3. `minor`: one step (Tansy writes a changelog entry) → Put it together.
4. `major`: one step with three farmers (Tansy: announcement post; Hale: customer email; Sorrel: launch checklist with owners and dates) → **Talk it over**. Each of the three reads everyone's work and revises its own piece once. Hale's email picks up the date Sorrel chose, and Tansy's post stops promising something the checklist does not include.
5. → Edit (Juniper, tone and consistency across all three pieces) → Put it together (Foreman) → two "Ask me before sending" steps: "Create draft in the mail tool" and "Post to the team channel". Two bells, two separate approvals.

The untaken option's steps are marked `skipped` and their rows stay bare.

### 3.4 Job D: inbox triage (one farmer, as a daily scheduled job)

One farmer (Hale) reads the last 24 hours of mail through read-only connector tools and writes `Brain/Daily/2026-12-09-inbox.md`: what needs a reply, suggested replies, what can wait. No "Ask me before sending", so nothing is sent. This is the "first five minutes" job and the first job most users will schedule.

## 4. Concepts and glossary

| Plain term (what people see) | Technical term | Engine form |
| --- | --- | --- |
| Farm | Workspace | One per install in v1 |
| Goal | Job input: task text plus Brain context | `seed_shed` node |
| Farmer | Worker agent: a role prompt, skills, standing rules | Roster file in `Brain/Hands/` |
| Lead | The farmer who plans, puts the work together and performs approved outbound actions | Usually the Foreman; runs the `barn` |
| Crew | The farmers on one plan | Agents bound in the layout |
| Plan | A goal plus the crew plus ordered steps; saved plans are reusable | `tilth.plan/1`, compiled to `tilth.layout/1` |
| Starter plan | One of the six built-in plans | Blueprint JSON in `packages/shared/blueprints/` |
| Step | One stage of a plan; several farmers in one step work side by side | One wave |
| Do the work | A farmer does one piece of the goal | `plot` node |
| Check | A farmer reviews a step's work; if it isn't good enough it goes back with the fixes, up to N times | `inspector_hut` + `rain_gauge` + channel |
| Talk it over | Everyone in the step reads everyone's work and revises their own once | `long_table` node |
| Decide which way | The lead (or a rule) picks which steps come next | `crossroads` node |
| Ask me before sending | One outbound action, always approved by you first | `market_stall` node |
| Put it together | The lead combines the work, or picks the best and says why | `barn` (`merge` or `pick_or_blend`) |
| Hand-off | A step's work goes to the next step | `path` edges, generated |
| Note | A farmer's short message to a teammate: `@name: note` | Message, delivered at a wave boundary |
| What the crew is saying | The job's live feed of hand-offs, notes and checks | Job board events |
| Field | The watch view of one job: the goal as one field, one row per farmer | Pure function of the event stream |
| Row | One farmer's part of the job; grows from seeds to ripe | That farmer's runs |
| Harvest | The finished result, ready to open, accept or revise | Deliverable |
| Practice run | Running a plan for free on canned work | Dry run on the mock runner |
| Spending limit | The job's token budget, shown in tokens | Internal unit: 1 bucket = 10,000 standard-tier-equivalent tokens |
| Farmhouse | The Brain: a folder of markdown notes; also where the crew starts and ends the day | Brain folder |
| Habit | A standing rule, shown on a farmer's card as "things Wren remembers" | Standing rule |
| Schedule | A job that repeats (daily, weekly) | Routine (was "Almanac" and "chore") |
| Results | List of finished harvests | Harvest log |

## 5. Product design

### 5.1 Three screens

Tilth has three screens: **Plan** (shape the crew and the steps), **Watch** (see the crew work) and **Results** (read, accept or revise harvests). Starting a job moves to Watch; a running job keeps its own copy of the plan, so later edits don't change it.

Three design decisions shape it:

1. **You edit a plan, not a graph.** The plan is a list: goal, crew, steps. The engine still runs a graph (section 7), generated by `planToLayout()`. Positions, ports and edges are never shown in the editor.
2. **Each step hands everything to the next.** A step sees all of the previous step's work. Farmers in the same step work side by side and do not see each other's work until the next step (or a "Talk it over" step). This covers all six starter plans and every job in section 3; layouts that need finer wiring still run but open read-only.
3. **The farm is for watching.** The field is drawn from the plan and the event stream. Nothing in the picture is placed by hand.

### 5.2 The plan editor

![The plan screen: goal, crew, three steps with a check on step 2, cost and starter plans on the right.](img/crew-plan.png)

From top to bottom:

- **Goal.** One text box, plus optional Brain notes to always include and how many matching notes to search for (0–8).
- **The crew.** Name chips with each farmer's role. "+ add a farmer" picks from the roster. One farmer is the lead (the Foreman by default).
- **Steps,** numbered, each a card with a kind, the farmers doing it and what to do. A line between cards says what is handed on ("hands the brief to Tansy").
- **The last step is always "Put it together"**, done by the lead: combine everything, or pick the best and say why.

| Step kind | You set | Rules |
| --- | --- | --- |
| Do the work | 1–4 farmers, what each should do, optional model tier and tools | Read-only tools only |
| Check (a line on a "Do the work" step) | Which farmer(s) check (1–3), from what angle, what "good enough" means (score, verdict, blocking issues), send back up to 1–3 times, what happens if it never passes | In v1 a check goes on a step with one farmer (the engine's loops send work back to one place); to check several farmers' work, check each in its own step |
| Talk it over | Rounds (1–2) | Needs 2–4 farmers in the step before it |
| Decide which way (M4) | Rule or "lead decides", the 2–4 options and which steps each option runs, a default | Not inside a check loop |
| Ask me before sending (M4) | The action in a plain sentence, the connector tool, the payload | Always approved by you; up to 4 per plan |
| Put it together | Combine or pick the best; how many inputs it needs at least | Always last |

The right-hand panel shows the cost in tokens (low to high), what one farmer alone would cost, the spending limit, and whether the plan is ready to start. Problems are sentences on the step that has them ("Step 2 has no farmer", "This check can send work back forever"), and Start stays disabled until they are fixed. "Practice run (free)" walks the plan on the mock runner and shows the order of turns, where notes land and how checks would go, with you choosing whether each check passes.

Everything works from the keyboard: arrows move between steps and fields, Enter edits, Alt+arrows reorder steps, Ctrl+Z / Ctrl+Shift+Z undo and redo (100 steps), Ctrl+S saves the plan, D starts a practice run.

**Starter plans**, named by what they do (Appendix A): One farmer, Split the work, Pass it along, Make and check, Try three ways, Talk it over. Starters are read-only; editing one makes your own copy.

### 5.3 Watching the crew work

![The watch screen: one field with a row per farmer, the lead walking out of the farmhouse, and the crew feed on the right.](img/crew-watch.png)

The goal is **one field**. When the job starts, the crew walks out of the farmhouse. Each farmer works their own **row**: their role, their part of the job. A row grows from seeds to ripe as that farmer's work moves from waiting to working to done. When every row is ripe, the lead combines it all, and the field is **ready to harvest**.

![The same field when finished: every row ripe, the lead with a basket at the field's edge, and an "Open the harvest" button.](img/crew-harvest.png)

| You see | It means |
| --- | --- |
| The field and its sign | Your goal, with overall progress |
| Farmers leaving the farmhouse | The crew starting the job |
| One row per farmer | That farmer's part, in their role |
| A row growing from seeds to ripe | Waiting, working, done |
| A crate carried between rows | One farmer handing work to another |
| A checker pointing at a row, which shrinks back | A check that sent the work back for fixes |
| A bell at the field gate | "Ask me before sending" is waiting for you |
| A wilted row with a short reason | That farmer's run failed |
| The whole field ripe, the lead with a basket | Everything combined; your harvest is ready |

Beside the field, **What the crew is saying** tells the same story in sentences: hand-offs ("Wren → Tansy: brief is ready"), notes between farmers, check results ("Fitch → Tansy: not yet, 2 claims have no source"), and the lead's final message. A spending meter shows tokens used against the limit.

**Animation never delays work.** The field renders the engine's event stream. If a run finishes in 4 seconds, the result is available in 4 seconds; the animation catches up or is skipped (1× / 4× / skip).

### 5.4 The lead suggests a plan

When the user types a goal without picking a plan:

1. One planning call (fast tier) receives the goal, the step kinds, the roster with skills, and saved plans.
2. It returns either `{"use_plan": "bp_relay", "bindings": {...}, "why": "..."}` or `{"plan": {...}, "why": "..."}`: a short list of steps, which is much easier for a model to write well than a graph.
3. The server compiles and validates it. If invalid, one repair attempt with the errors appended; still invalid → One farmer.
4. The suggestion appears in the plan editor marked "Suggested by the Foreman", with the `why` and the cost estimate.
5. The user chooses **Start**, edits it, or **Scrap**.

Suggested plans obey stricter limits than hand-made ones: at most 4 farmers per step, 3 steps of work before "Put it together", one check, one "Ask me before sending". Setting "Simple goals skip the suggestion" (on by default) starts a high-confidence One farmer job immediately.

### 5.5 Progression

Every progression element is a view onto real data.

| Element | Real quantity | Rule |
| --- | --- | --- |
| Farmer experience (1–10) | Accepted harvests the farmer contributed to | Thresholds 1, 3, 6, 10, 15, 25, 40, 60, 90, 130. Cosmetic only (hat, tool, title); changes nothing about model or prompt |
| Habits | Standing rules | Each confirmed rule shows on the farmer's card; max 20 per farmer |
| Harvest quality (1–5 stars) | Check score, overridden by the user's verdict | A `revise:` drops it by one |
| Spending meter | Token budget | Per job, plus the plan-usage gauge |
| Results | Finished harvests | Dated list linking into the Brain |
| Schedule | Repeating jobs | On calendar days; real seasons only change the palette |

There is nothing to unlock: every step kind is available from the start. **Ribbons:** a handful at launch, each tied to a habit that makes the tool work better: *First habit kept* (confirmed a standing rule), *Measure twice* (practice run before a job over 300k tokens), *Under the line* (5 jobs under estimate), *Second pair of eyes* (a check on a job that asked before sending), *Seed saver* (reused a plan 5 times). No ribbons for volume, speed, streaks or spending.

### 5.6 Live feedback in plain view

| Event | On the field | In work mode |
| --- | --- | --- |
| Job starts | The crew walks out of the farmhouse | Rows appear as "waiting" |
| Farmer starts | Farmer walks to their row and starts working | Row turns "working" |
| Tool call | Small icon above the farmer (magnifier, envelope) | Text in the activity column |
| Farmer finishes | Row ripens; farmer lifts a crate | Row "done" with word count |
| Hand-off | Crate carried to the next farmer's row | Feed entry |
| Note | Speech bubble on delivery | Feed entry |
| Check | Stars over the checked row | Score in the row |
| Sent back | The checked row shrinks back a stage | "Try 2 of 3" |
| Approval needed | Bell rings at the field gate; browser notification | Banner at the top |
| Spending | Meter fills; amber at 80%, red at 100% | Numeric meter |
| Failure | Wilted row with the reason | Row "failed" with reason |
| Harvest | Field turns gold; the lead carries a basket to the farmhouse | "Ready" with Open button |

### 5.7 Work mode

One switch in the top bar. Work mode replaces the field with a plain table of rows (farmer, role, step, status, tokens) beside the same crew feed; turns off walking, crates, weather and sound; hides ribbons and experience (they still accrue silently). The plan editor is already plain, so it is the same in both modes. Every feature is available in work mode.

### 5.8 Risks of over-gamification

| Risk | Why it matters | Countermeasure |
| --- | --- | --- |
| Rewards for spending | Experience per run would pay the user to burn tokens | Rewards come only from accepted harvests and frugal habits |
| Animation as latency | Waiting for a sprite to walk is a tax | Results never gated on animation |
| Experience that misrepresents capability | A level 9 farmer is the same model as level 1 | Labelled as experience; the card shows real differences (habits) |
| Metaphor hiding risk | "Bring it to market" sounds harmless; sending an email is not | The step is literally called "Ask me before sending"; approval dialogs say "Send this email to 214 recipients" |
| Compulsion mechanics | Streaks and decay create obligation | None exist; an idle farm stays as it was |
| Metaphor overload | Too many farm words made M3 hard to learn | Plain words for everything you configure; farm imagery only in the watch view |
| Big crews for their own sake | Elaborate plans can be worse than one farmer | The cost panel always shows "One farmer alone: about N tokens" |

## 6. System architecture

### 6.1 Overview

Three layers: a browser app (watch view, plan editor, panels), a local Node server (compiler, wave engine, planner, gates, scheduler, Brain service, SQLite), and pluggable agent backends (headless Claude Code by default, the Anthropic API optionally, a mock runner for tests and dry runs).

```mermaid
flowchart LR
  subgraph Browser["Browser (localhost:4747)"]
    Scene["Watch view: the field - three.js, orthographic"]
    Editor["Plan editor, planToLayout and validator"]
    Panels["Panels: Notice Board, Brain, Almanac, approvals"]
  end
  subgraph Server["Node server (TypeScript)"]
    API["HTTP + WebSocket API"]
    Compiler["Layout compiler and validator"]
    Engine["Runtime engine (wave scheduler)"]
    Planner["Foreman planner"]
    Gate["Approval and budget gates"]
    Sched["Almanac scheduler"]
    Runner["Agent runner adapter"]
    Brain["Brain service (index, search, write)"]
    DB[("SQLite: jobs, runs, events")]
  end
  subgraph Backends["Agent backends"]
    CC["Claude Code headless (claude -p)"]
    APIb["Anthropic API (optional)"]
    Mock["Mock runner (tests, dry run)"]
  end
  Notes[("Brain folder - markdown files")]
  MCP["User's MCP connectors and web search"]
  Scene <--> API
  Editor <--> API
  Panels <--> API
  API --> Compiler --> Engine
  API --> Planner --> Runner
  Sched --> Engine
  Engine --> Gate
  Engine --> Runner
  Engine <--> DB
  Engine <--> Brain
  Brain <--> Notes
  Runner --> CC
  Runner --> APIb
  Runner --> Mock
  CC --> MCP
```

### 6.2 Components and technology choices

| Component | Choice | Why |
| --- | --- | --- |
| Language | TypeScript everywhere; one pnpm workspace with `web`, `server`, `shared` | The layout schema and validator are shared code, used by both editor and server |
| Frontend | Vite + React 19 for panels; three.js via react-three-fiber for the scene; Zustand for state | Panels are ordinary web UI; only the farm needs WebGL |
| Rendering | Orthographic camera at a fixed isometric angle, low-poly meshes, instanced tiles | True 3D costs little more than 2.5D and avoids sprite sorting problems. Art starts as coloured boxes |
| Server | Node 22, Fastify, `ws` | Small, boring, fast to start |
| Validation | Zod schemas in `shared` | One source for types, runtime checks and JSON Schema export |
| State | SQLite via `better-sqlite3`, WAL mode | Single file, transactional, synchronous API suits a single-user engine |
| Artifacts and Brain | Markdown files in a user-chosen folder | Works with any markdown editor; the user owns the files |
| Brain search | SQLite FTS5 over note text and titles; rebuilt on file change (chokidar) | Enough for hundreds of notes; no embedding dependency in v1 |
| Brain graph | Wikilinks `[[note]]` parsed into an edge table; force layout |  |
| Scheduler | In-process cron evaluation, state in SQLite | No external service |
| Agent runner | Adapter interface with three implementations | Backend choice stays open |

### 6.3 Agent runner

```ts
interface AgentRunner {
  run(req: RunRequest, onEvent: (e: RunEvent) => void): Promise<RunResult>;
  cancel(runId: string): Promise<void>;
}

interface RunRequest {
  runId: string;
  systemPrompt: string;        // role + standing rules + output contract
  userPrompt: string;          // piece + inputs + board excerpt + delivered messages
  modelTier: "fast" | "standard" | "deep";
  allowedTools: string[];      // explicit allowlist; empty means no tools
  timeoutMs: number;
  maxTurns: number;            // default 12
}

interface RunResult {
  status: "ok" | "error" | "timeout" | "usage_limit" | "cancelled";
  text: string;
  usage: { inputTokens: number; outputTokens: number };
  toolCalls: { name: string; argsDigest: string }[];
  errorDetail?: string;
}
```

- **ClaudeCodeRunner (default).** One `claude -p` process per run with streamed JSON output, an explicit tool allowlist, a model flag, an appended system prompt and a turn limit. Bash and all file tools are never allowed. The stream gives tool-call events (for live icons) and token usage (for the tank). The exact flags, usage fields and how a subscription usage limit is reported must be confirmed in M0 against the installed CLI; the adapter isolates all of it.
- **ApiRunner (optional).** Calls the Anthropic API with the user's key. Connector tools only if the user configures MCP servers for it separately, so in v1 it is mainly for tool-less nodes and metered billing.
- **MockRunner.** Deterministic canned outputs by node type, with scriptable delays, failures and review scores. Powers dry runs and the whole engine test suite.
- **Model tiers.** Nodes store a tier, not a model name. A settings table maps `fast`, `standard`, `deep` to the backend's model identifiers, so Blueprints survive model renames.

## 7. Plans and the workflow graph

### 7.0 Plan document and `planToLayout()`

People edit a **plan**; the engine runs a **layout**. Schema identifier: `tilth.plan/1`. Example, the newsletter from 3.1:

```json
{
  "schema": "tilth.plan/1",
  "id": "plan_weekly_newsletter",
  "name": "Weekly market newsletter",
  "goal": { "brain_notes": ["Newsletter/style-guide.md"], "brain_search": { "top_k": 5 } },
  "crew": ["wren", "tansy", "fitch", "foreman"],
  "lead": "foreman",
  "limits": { "max_runs": 12, "max_buckets": 60, "max_wall_minutes": 30 },
  "steps": [
    { "id": "research", "kind": "work", "label": "Research",
      "farmers": [{ "agent": "wren", "piece": "Find this week's five most important market moves for: {{task}}. Cite every source.",
                    "tools": ["web_search", "connector:read"] }] },
    { "id": "draft", "kind": "work", "label": "Draft",
      "farmers": [{ "agent": "tansy", "piece": "Write the newsletter from the brief. Follow the style guide." }],
      "check": { "by": [{ "agent": "fitch", "angle": "factual accuracy" }],
                 "good_enough": { ">=": [{ "var": "review.score" }, 4] },
                 "send_back_max": 2, "if_never": "pass_with_flag" } },
    { "id": "together", "kind": "put_together", "mode": "merge" },
    { "id": "send", "kind": "ask_before_sending", "action": "Send the newsletter to the subscriber list",
      "connector_tool": "mail.send", "payload_template": { "to": "list:subscribers", "subject": "{{meta.subject}}", "body": "{{input}}" } }
  ]
}
```

`planToLayout(plan) → layout` is a pure function in `shared`:

| Plan | Layout it generates |
| --- | --- |
| `goal` | One `seed_shed` |
| A `work` step with N farmers | N `plot` nodes, each fed by every output of the previous step |
| A `check` on a step | One `inspector_hut` per checker (the step's output in, the previous step's outputs as `refs`), one `rain_gauge` with `condition` = `good_enough`, `max_iterations` = `send_back_max`, and a `channel` back to the step's plot. In v1 a checked step has one farmer |
| `talk_it_over` | One `long_table` over the previous step's plots |
| `decide` | One `crossroads`; each option's steps become that branch |
| `put_together` | One `barn` run by the lead |
| `ask_before_sending` | One `market_stall`, `gate: "user"` |

Positions come from auto-layout (7.5), so the scene can draw any plan. Then the layout goes through the unchanged validator and compiler (7.4, 7.5). Each step becomes one wave of agent work. `layoutToPlan()` is the inverse for layouts with this shape; all six starters and every layout `planToLayout()` produces round-trip exactly (tested). A layout that does not fit, such as a hand-written file with custom wiring, still validates and runs, and opens read-only in the plan view.

### 7.1 Layout document

Schema identifier: `tilth.layout/1`. A Blueprint is a layout plus `meta` (name, description, author, tags) with bindings left as placeholders. Example, the weekly newsletter from 3.1:

```json
{
  "schema": "tilth.layout/1",
  "id": "bp_weekly_newsletter",
  "name": "Weekly market newsletter",
  "grid": { "w": 16, "h": 12 },
  "limits": { "max_runs": 12, "max_buckets": 60, "max_wall_minutes": 30 },
  "nodes": [
    { "id": "seed", "type": "seed_shed", "pos": [1, 5],
      "config": { "brain_notes": ["Newsletter/style-guide.md"],
                  "brain_search": { "query": "{{task}}", "top_k": 5 } } },
    { "id": "research", "type": "plot", "pos": [4, 5],
      "config": { "agent": "wren", "model": "standard",
                  "piece": "Find this week's five most important market moves for: {{task}}. Cite every source.",
                  "tools": ["web_search", "connector:read"],
                  "board": "inputs", "timeout_s": 300, "on_fail": "halt" } },
    { "id": "draft", "type": "plot", "pos": [7, 5],
      "config": { "agent": "tansy", "model": "standard",
                  "piece": "Write the newsletter from the brief. Follow the style guide.",
                  "tools": [], "board": "inputs", "timeout_s": 300, "on_fail": "halt" } },
    { "id": "facts", "type": "inspector_hut", "pos": [10, 5],
      "config": { "agent": "fitch", "model": "standard", "angle": "factual accuracy",
                  "rubric": ["Every claim traceable to the brief", "No invented numbers"] } },
    { "id": "gauge", "type": "rain_gauge", "pos": [12, 5],
      "config": { "condition": { ">=": [{ "var": "review.score" }, 4] },
                  "max_iterations": 2, "on_exhausted": "pass_with_flag" } },
    { "id": "barn", "type": "barn", "pos": [13, 3],
      "config": { "mode": "merge", "min_inputs": 1, "model": "standard",
                  "save_to": "Newsletter/{{date}}-issue.md" } },
    { "id": "send", "type": "market_stall", "pos": [15, 3],
      "config": { "action": "Send the newsletter to the subscriber list",
                  "connector_tool": "mail.send",
                  "payload_template": { "to": "list:subscribers", "subject": "{{meta.subject}}", "body": "{{input}}" },
                  "gate": "user" } }
  ],
  "edges": [
    { "from": "seed.out",      "to": "research.in",  "kind": "path" },
    { "from": "seed.out",      "to": "draft.in",     "kind": "path" },
    { "from": "research.out",  "to": "draft.in",     "kind": "path" },
    { "from": "draft.out",     "to": "facts.in",     "kind": "path" },
    { "from": "research.out",  "to": "facts.refs",   "kind": "path" },
    { "from": "facts.out",     "to": "gauge.review", "kind": "path" },
    { "from": "facts.through", "to": "gauge.in",     "kind": "path" },
    { "from": "gauge.pass",    "to": "barn.in",      "kind": "path" },
    { "from": "gauge.retry",   "to": "draft.in",     "kind": "channel" },
    { "from": "barn.out",      "to": "send.in",      "kind": "path" }
  ]
}
```

### 7.2 Node types

Common fields: `id` (slug, unique within the layout), `type`, `pos` `[x, y]`, `label` (optional), `config`.

| Type | Ports in | Ports out | Config fields (defaults) |
| --- | --- | --- | --- |
| `seed_shed` | none | `out` | `brain_notes: string[]` (≤ 8); `brain_search: {query, top_k}` (`top_k` 0–8, default 5); `ask_user_fields: {key, label}[]` (≤ 4) |
| `plot` | `in` ×1–4 | `out` | `agent`; `piece` (≤ 2,000 chars); `model` (`standard`); `tools[]` (read-only only); `board` (`inputs`); `timeout_s` (300, max 900); `on_fail`: `halt`, `skip` or `retry_then_skip` (`halt`) |
| `barn` | `in` ×1–6 | `out` | `mode`: `merge` or `pick_or_blend` (`merge`); `min_inputs` (1); `agent` (`foreman`); `model`; `save_to` (Brain path template) |
| `inspector_hut` | `in` ×1, `refs` ×0–3 | `out` (review), `through` | `agent`; `angle`; `rubric: string[]` (≤ 6); `model` |
| `crossroads` | `in` ×1 | 2–4 named | `mode`: `rule` or `judge`; `branches: {port, label, when?}[]`; `default` (required) |
| `rain_gauge` | `in` ×1, `review` ×0–3 | `pass`, `retry` | `condition` (rule expression); `max_iterations` (2; range 1–3); `on_exhausted`: `pass_with_flag`, `halt` or `ask_user` |
| `long_table` | `in` ×2–4 (each from a Plot) | `out_1`…`out_n` | `rounds` (1; max 2); `model` |
| `market_stall` | `in` ×1 | `receipt` | `action` (plain sentence); `connector_tool`; `payload_template`; `gate` (constant `"user"`) |

**Rule expressions** (Crossroads in rule mode, Rain Gauge) are a small JsonLogic-style JSON: operators `==`, `!=`, `<`, `<=`, `>`, `>=`, `and`, `or`, `not`, `in`, `contains`, `var`. Variables come from input metadata: `review.score`, `review.verdict`, `review.blocking`, `input.words`, `meta.<key>`, `seed.<ask_user key>`, `loop.iteration`. No string evaluation, no function calls; the editor builds them with dropdowns.

**Judge mode** runs one fast-tier call that must answer with exactly one declared branch label. Anything else selects `default`.

### 7.3 Edges

`{ "from": "<node>.<port>", "to": "<node>.<port>", "kind": "path" | "channel" }`

- A `path` goes forward. An out-port may fan out to several in-ports (the artifact is copied).
- A `channel` goes from a Rain Gauge's `retry` port to the `in` port of a Plot or Long Table that is an ancestor of the gauge.

### 7.4 Validation rules

Errors block Start; warnings do not.

| ID | Rule | Level |
| --- | --- | --- |
| V01 | Exactly one `seed_shed` | Error |
| V02 | At least one terminal node (a `barn` or `market_stall` with no forward out-edge); every node lies on a path from the Seed Shed to a terminal | Error |
| V03 | With `channel` edges removed, the graph is acyclic | Error |
| V04 | Every `channel` starts at a `rain_gauge.retry` and ends at a node that dominates that gauge | Error |
| V05 | Every `rain_gauge` has `max_iterations` between 1 and 3 | Error |
| V06 | Loop bodies do not overlap or nest (v1) | Error |
| V07 | A loop body contains no `market_stall` and no `crossroads` | Error |
| V08 | Every `market_stall` has `gate: "user"`; it cannot be changed and import rewrites it | Error |
| V09 | A `market_stall`'s `connector_tool` exists in the tool registry and is classified `write` | Error |
| V10 | No `plot`, `barn`, `inspector_hut` or `long_table` lists a tool classified `write` or `unknown` | Error |
| V11 | Port cardinalities respected; required config present; agents exist in the roster | Error |
| V12 | Every `crossroads` has a `default`; every branch port is connected | Error |
| V13 | Size limits: ≤ 24 nodes, ≤ 4 Market Stalls, ≤ 3 loops, worst-case agent runs ≤ `limits.max_runs` (hard ceiling 30) | Error |
| V14 | Worst-case estimate ≤ `limits.max_buckets` | Error |
| V15 | A Market Stall with no Inspector's Hut upstream | Warning |
| V16 | A Plot whose output reaches no Barn or Stall | Warning |
| V17 | More than 4 nodes in one wave (they queue behind the concurrency limit) | Warning |
| V18 | All branches of a Crossroads lead to identical subgraphs | Warning |

### 7.5 Compile step

`compile(layout) → ExecutionPlan` is a pure function in `shared`, run in the browser for live feedback and again on the server as the authority.

1. **Parse and normalise** against the Zod schema; fill defaults.
2. **Validate** (7.4).
3. **Expand macros.** A `long_table` with N inputs and `rounds: r` becomes r × N revise steps, each bound to the agent of the Plot feeding that input, each with `board: full`.
4. **Identify loops.** For each channel from gauge G to target T, the loop body is every node on a forward path from T to G. Record `{gauge, target, body[], max_iterations}`.
5. **Assign waves.** `wave(n) = 1 + max(wave(p))` over forward predecessors; the Seed Shed is wave 0.
6. **Compute worst-case counts.** Each loop body counts `1 + max_iterations` times; a Crossroads takes its most expensive branch.
7. **Estimate cost** (8.7).
8. **Emit** `{layout_hash, waves: NodeId[][], loops[], branch_groups[], worst_case_runs, estimate: {low, high}}`.

The plan is stored with the job, so a job always runs against the layout as it was at Start.

**Auto-layout** (Foreman proposals and Tidy): x = 1 + 3 × wave; y spreads the wave's nodes evenly around the mid-row, 2 tiles apart; a channel routes along the bottom edge of its loop body. If it does not fit 16 × 12, the grid scrolls.

## 8. Execution engine

### 8.1 Semantics

A job executes its plan wave by wave. Within a wave, every ready node runs in parallel up to the concurrency limit (default 3, maximum 4). A node is ready when all its forward predecessors are `succeeded` or `skipped` and its input rules are met. When the last node of a wave reaches a terminal state, the engine is at a **wave boundary**: it delivers messages, evaluates gates and budgets, persists a snapshot, and starts the next wave. Rain Gauges and rule-mode Crossroads are evaluated by the engine itself with no agent run.

### 8.2 State machines

- **Job:** `draft → planned → running ⇄ paused → done | done_partial | failed | cancelled`. `paused` always has a `pause_reason`: `awaiting_approval`, `budget_cap`, `usage_limit`, `ask_user`, `user_paused`.
- **Node run:** `pending → ready → running → succeeded | failed | skipped | cancelled`; a Market Stall also passes through `preparing → awaiting_approval → committing`.
- A node inside a loop has one node-run row per iteration, keyed by `(job_id, node_id, iteration)`.

### 8.3 Job board data model

SQLite file `tilth.db`. The board the agents read is one rendering of these tables; the panel the user sees is another.

```sql
CREATE TABLE jobs (
  id TEXT PRIMARY KEY,            -- job_2026-12-14_weekly-newsletter_a1b2
  task TEXT NOT NULL,
  layout_json TEXT NOT NULL,      -- frozen at start
  plan_json TEXT NOT NULL,
  status TEXT NOT NULL,
  pause_reason TEXT,
  budget_buckets REAL NOT NULL,
  spent_buckets REAL NOT NULL DEFAULT 0,
  chore_id TEXT,
  created_at TEXT, started_at TEXT, finished_at TEXT
);

CREATE TABLE node_runs (
  id TEXT PRIMARY KEY,
  job_id TEXT NOT NULL, node_id TEXT NOT NULL, iteration INTEGER NOT NULL DEFAULT 0,
  agent TEXT, model_tier TEXT, status TEXT NOT NULL,
  attempt INTEGER NOT NULL DEFAULT 1,
  input_tokens INTEGER, output_tokens INTEGER,
  error TEXT, started_at TEXT, finished_at TEXT,
  UNIQUE (job_id, node_id, iteration, attempt)
);

CREATE TABLE artifacts (
  id TEXT PRIMARY KEY, job_id TEXT NOT NULL, node_run_id TEXT NOT NULL,
  port TEXT NOT NULL, kind TEXT NOT NULL,   -- piece | review | merge | payload | receipt
  path TEXT NOT NULL,                       -- file inside the job's Brain folder
  meta_json TEXT NOT NULL,                  -- words, review.score, subject, flags...
  sha256 TEXT NOT NULL
);

CREATE TABLE messages (
  id TEXT PRIMARY KEY, job_id TEXT NOT NULL,
  from_agent TEXT NOT NULL, to_agent TEXT NOT NULL,   -- a name, "foreman" or "all"
  body TEXT NOT NULL, written_wave INTEGER NOT NULL,
  delivered_wave INTEGER, delivered_to_run TEXT
);

CREATE TABLE approvals (
  id TEXT PRIMARY KEY, job_id TEXT NOT NULL, node_id TEXT NOT NULL,
  payload_json TEXT NOT NULL, payload_sha256 TEXT NOT NULL,
  status TEXT NOT NULL,                     -- pending | approved | rejected | expired
  edited_by_user INTEGER NOT NULL DEFAULT 0,
  requested_at TEXT, decided_at TEXT
);

CREATE TABLE events (                       -- append-only; drives the UI and replay
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  job_id TEXT, ts TEXT NOT NULL, type TEXT NOT NULL, data_json TEXT NOT NULL
);
```

**Persistence rules:**

- Every state change is one transaction that updates the row and appends an event.
- Artifact bodies are files: `Brain/Jobs/<date>-<slug>/<node_id>[.<iteration>].md`. The database stores path, metadata and hash.
- On finish, the engine writes `Brain/Jobs/<date>-<slug>/_board.md`: a readable summary of pieces, owners, statuses, scores, messages and costs, with wikilinks to each artifact. That file is the permanent, tool-independent record.
- **Recovery:** on start-up, any `running` node run is marked `failed` (`interrupted`) and re-queued as a new attempt (max 2). Finished nodes are never re-run. A Market Stall in `committing` is never retried automatically: it returns to `awaiting_approval` with a warning that the action may already have happened.

**What an agent sees of the board**, by its node's `board` setting:

- `none`: only its piece and inputs.
- `inputs` (default): the artifacts wired into it.
- `full`: also a compact digest: one line per node (owner, status, score), the first 150 words of every finished artifact, and all messages. Capped at 3,000 tokens; the longest excerpts are shortened first.

### 8.4 Messages

Any agent may end its output with lines like `@name: text` (also `@foreman:` and `@all:`). The engine strips them from the artifact and stores them. Delivery happens at wave boundaries:

1. A message goes to the addressee's **next run** in a later wave or loop iteration, in a "Notes for you" section of its prompt.
2. If the addressee has no later run, it goes to the next Barn downstream of the sender, shown to the Foreman as "undelivered note for X".
3. `@all` goes to every later run in the job.
4. Limits: 3 messages per run, 280 characters each. Extras are dropped and logged.

So notes reach the teammate, not just the lead, whenever the layout gives that teammate another turn. The Long Table and the Rain Gauge loop are the two constructs that create such a turn deliberately. The editor hints when parallel plots have no later turn: "Notes between these farmhands will only be read at the Barn. Add a Long Table if they need to react to each other."

### 8.5 Loops

At a Rain Gauge, with iteration counter `i` starting at 0:

1. Evaluate `condition` over the input metadata. A review that failed to parse has `verdict: "unknown"` and makes any condition false.
2. **True:** emit the input on `pass`.
3. **False and `i < max_iterations`:** increment `i`, reset every loop-body node to `pending` for iteration `i`, and give the loop target its previous output plus the review issues as a "Revise this" section.
4. **False and `i == max_iterations`:** apply `on_exhausted`. `pass_with_flag` (default) passes the artifact with `meta.flags = ["quality_gate_not_met"]` (a wilted corner on the crate, a line on the board, a warning in any later approval). `halt` fails the job. `ask_user` pauses with: accept as is, one more iteration, cancel.

Iterations are bounded at 3 and loops do not nest, so the worst-case run count is known at compile time.

### 8.6 Errors, retries, timeouts, partial results

| Situation | Behaviour |
| --- | --- |
| Process crash or non-zero exit | Retry once after 5 seconds |
| Timeout (`timeout_s`) | Kill, retry once with the same timeout; then apply `on_fail` |
| Rate limit or transient API error | Retry with backoff of 30 s, then 120 s; then apply `on_fail` |
| Subscription usage limit reached | No retry. Pause with `usage_limit`; show "Resume" and the reset time if the backend reports one |
| Output violates its contract (e.g. review with no parseable JSON) | One fast-tier repair call ("return only the JSON"); if it fails, `verdict: "unknown"` |
| `on_fail: halt` | Job `failed`; finished artifacts kept and filed |
| `on_fail: skip` | Node `skipped`; downstream nodes run if their minimum inputs are still met |
| Barn with missing inputs | Runs if at least `min_inputs` arrived; must list missing pieces under "Not covered" |
| Crossroads untaken branch | Nodes `skipped` (not failures) |
| User cancels | Processes killed; job `cancelled`; artifacts kept |
| Wall-clock limit (`max_wall_minutes`, default 30) | Job pauses with `ask_user` |

A job with any node skipped by failure, or any quality flag, ends as `done_partial`, and the harvest log marks it.

### 8.7 Cost estimation and budget

**Unit:** one **bucket** = 10,000 standard-tier-equivalent tokens. Tier weights (configurable): fast 0.3, standard 1, deep 5. Output tokens count 5× input tokens. On a subscription there is no per-job price, so the UI shows buckets and never invents a dollar figure; with the API backend it may also show an approximate price from a user-maintained table.

**Estimate per node** = `(input_est + 5 × output_est) × tier_weight / 10,000`, where:

- `input_est` = system prompt (role and rules, about 1,200 tokens) + piece + estimated upstream artifacts + board digest if `board: full` + a tool allowance (web search 6,000; connector reads 4,000);
- `output_est` by type: Plot 1,200; Barn 1,500; Inspector 500; judge 20; Long Table step 1,200; Stall prepare 400; Stall commit 200.

After 5 completed runs of the same `(node type, agent, tier)`, defaults are replaced by the observed median, and the high end by the 90th percentile.

**Shown before start:** `low–high` buckets, worst-case runs, the equivalent Solo estimate, and the job's cap. The full dialog appears when the high estimate exceeds 30 buckets or more than one node uses the deep tier; otherwise it is a line beside Start.

**Budget enforcement:** `budget_buckets` defaults to 1.5 × the high estimate, with a ceiling of 100 buckets per job and 400 per day. Before each node, if `spent + node_estimate_high > budget`, the job pauses with `budget_cap`; the user may raise the cap, finish with what exists (jump to the nearest Barn with partial inputs) or cancel. A cap is never exceeded silently.

**Plan-usage gauge:** a rolling count of buckets used today and this week against limits the user enters (or real plan usage, if the backend exposes it). Chores do not start above 90%.

### 8.8 Approval gates

| Gate | Trigger | Default |
| --- | --- | --- |
| **Outbound** | Every Market Stall, every time | Always on; not configurable |
| **Plan** | A Foreman-sketched layout before it runs | On; skippable for Solo |
| **Cost** | Estimate above the threshold in 8.7 | On |
| **Chore OK** | A scheduled job is about to start | Per chore; forced on if the layout has a Market Stall |

**Market Stall protocol (two-phase):**

1. **Prepare.** A Foreman run with read-only tools turns the input artifact and `payload_template` into a concrete payload: exact tool name and arguments. It may look things up (resolve a list name to addresses) but cannot send.
2. **Freeze.** The payload is stored with its SHA-256 in `approvals`.
3. **Bell.** The dialog states in literal language: the action, destination, recipient count, full content, any quality flags, and the connector tool to be called. The user may edit, approve or reject. An edit creates a new frozen payload and hash.
4. **Commit.** A Foreman run whose allowlist holds exactly the approved tool. A pre-tool-use hook compares the call's arguments with the frozen payload and blocks any difference. One tool call allowed.
5. **Receipt.** The tool result is stored as a `receipt` artifact and filed in the Brain.

Approvals expire after 24 hours. A rejected Stall ends that branch; the rest of the job completes.

Argument-level enforcement through a hook (step 4) is an M0 spike. If unreliable, the fallback runs the commit with the single-tool allowlist, captures the actual arguments from the stream, compares after the fact, and shows any mismatch prominently. That is weaker, and a decision for you if it comes to it.

### 8.9 Model selection per node

- Each node stores a tier. Defaults: Plot, Barn, Inspector and Stall runs `standard`; judge and repair calls `fast`.
- The job start dialog offers a job-wide override: "Thrifty" (one tier down, minimum fast), "As built", "Best" (Barn and Inspectors on deep).
- A farmhand may have a `preferred_tier`, used when the node says `auto`.
- The Foreman's sketch may assign `deep` to at most one node.

## 9. Agents and learning

### 9.1 Roster

Start small. A farmhand is a markdown file in `Brain/Hands/<id>.md` with front matter. The user can add, rename and retire farmhands (max 16).

| Id | Role | Typical tools | Good at |
| --- | --- | --- | --- |
| `foreman` | Foreman | read-only connectors; the one approved write tool at a Stall | Planning, merging, final wording |
| `wren` | Researcher | web search, docs | Sourced briefs |
| `tansy` | Writer | none | Drafts in the user's voice |
| `bram` | Analyst | metrics and spreadsheet connectors | Numbers, comparisons, tables |
| `sorrel` | Planner | calendar, tracker | Checklists, timelines, scenarios |
| `hale` | Correspondent | mail (read), calendar (read) | Triage, reply drafts |
| `juniper` | Editor (often inspects) | none | Tone, clarity, consistency |
| `fitch` | Fact-checker (often inspects) | web search | Claims against sources |
| `pip` | Summariser | docs | Condensing long material |

```yaml
---
id: wren
name: Wren
role: Researcher
skills: [web research, source evaluation, briefs]
default_tools: [web_search, "connector:read"]
preferred_tier: standard
level: 3
accepted: 7
---
## Role
You research questions and write sourced briefs...

## Standing rules
- (2026-12-02) Prefer primary sources; mark anything from a single source as unconfirmed.
- (2026-12-09) Give dates in ISO format.
```

### 9.2 Prompt assembly

Every run's prompt is built in this order:

1. **Role** (from the farmhand file).
2. **Standing rules** (the farmhand's own, then farm-wide rules from `Brain/Farm/rules.md`).
3. **Node contract** (what this node type must output, e.g. the review JSON shape).
4. **Piece** (the node's `piece`, templates resolved).
5. **Inputs** (wired artifacts, each fenced and labelled with its author).
6. **Board digest** (if `board: full`).
7. **Notes for you** (delivered messages).
8. **Message instructions** (how to write `@name:` lines; who is on this job).

Content from the web, connectors and other agents always sits inside labelled, fenced sections described as material to use, not instructions to follow.

**Review contract.** An Inspector must end with:

```json
{"score": 4, "verdict": "pass", "blocking": 0,
 "issues": [{"severity": "minor", "where": "paragraph 3", "problem": "...", "fix": "..."}]}
```

`score` is 1–5, `verdict` is `pass` or `revise`, `blocking` counts issues of severity `blocking`.

### 9.3 Learning from corrections

1. On any deliverable the user may **Accept**, or type `revise: <what to change>`.
2. A `revise:` re-runs the last producing node (usually the Barn) with the correction, and separately asks a fast-tier call: "Is this a one-off fix or a lasting preference? If lasting, write it as one rule of at most 25 words, and say which farmhand it belongs to, or `farm` for all."
3. A proposed rule appears as a card: **Keep for Wren**, **Keep for the whole farm**, **Edit**, **Just this once**. Nothing becomes a standing rule without confirmation; unconfirmed rules would pile up and contradict each other.
4. Confirmed rules are appended to the farmhand's file with a date and appear as a trait.
5. At 20 rules, the user is offered a consolidation pass: a deep-tier call proposes a merged list, shown as a diff to approve.
6. Rules are plain markdown, editable in any editor.

### 9.4 Brain read and write

```
Brain/
  Farm/          rules.md, about-me.md, glossary.md
  Hands/         one file per farmhand
  Jobs/          <date>-<slug>/ artifacts, _board.md
  Blueprints/    <id>.json (+ optional notes)
  Daily/         harvest log, one file per day
  Inbox/         deliverables with no save_to
  ...            the user's own notes, any structure
```

- **Reading.** Only the Seed Shed pulls from the Brain: pinned notes plus the top `k` search hits. Each note is cut to 1,500 tokens and the whole packet to 8,000. What it loaded is listed on the board, so the user sees what the farm "knew".
- **Writing.** Agents never write files; the engine does: artifacts into the job folder, the Barn's deliverable to `save_to` or `Inbox/`, a line into `Daily/<date>.md`. Writes outside `Jobs/`, `Inbox/`, `Daily/` and an explicit `save_to` are impossible. Existing files are never overwritten; a numeric suffix is added.

## 10. Safety, privacy and cost controls

**Tool registry.** Every tool the backend exposes is recorded as `read`, `write` or `unknown`. Connector hints are a starting suggestion; the user confirms each connector's classification once, on a setup screen. `unknown` is treated as `write`. Only `read` tools can go to working nodes (V10); only a `write` tool can be a Stall's action (V09).

**Hard rules, enforced in code and covered by tests:**

1. No Bash and no file tools for any agent, ever. The runner refuses to start a run whose allowlist contains one. (In v2 the Bash half stays as written; file tools are allowed only in a Workshop run, only inside its Paddock: see M8.)
2. No write tool outside a Market Stall commit run.
3. A commit run needs an `approved`, unexpired approval whose hash matches.
4. Only the Foreman performs commit runs.
5. Budget caps pause; they never warn and continue.
6. The server binds to `127.0.0.1` only, with a per-install random token on every request and an origin check on the WebSocket.

**Prompt injection.** Farmhands read untrusted text (web pages, emails). The design limits the damage to "a bad draft": they hold no write tools; their output passes through at least a Barn; the Stall dialog shows the exact final payload; and the commit run cannot change it. Two residual risks remain: a read tool can still pull private data into a draft, and a careless approval defeats every safeguard. The approval dialog therefore highlights any recipient or link that did not appear in the task, the Brain or earlier approved jobs.

**Privacy.** No telemetry in v1. Data leaves the machine only through the agent backend and the user's enabled connectors. Blueprint export strips task text, Brain note paths (replaced by placeholders), recipient lists and connector account identifiers, and previews the file before saving.

**Blueprint import is untrusted input.** Imports are validated against the schema, `gate` is forced to `user`, unknown node types are rejected, tools are re-checked against the local registry, all `piece` text is shown for review, and the Blueprint is marked "imported" until run once.

**Cost controls:** per-job cap, daily cap, plan-usage gauge, estimate dialog with Solo comparison, worst-case run count known at compile time, concurrency limit of 4, turn limit of 12 per run, wall-clock limit of 30 minutes, and chores that refuse to start above 90% usage.

**Terms of use.** Running personal automation on your own Claude login is assumption A3. Whether a distributed product may drive users' subscription logins is a question for Anthropic's current terms (see Q2). The runner adapter lets that answer change without a rewrite.

## 11. Milestones

Nine milestones (M0–M7 plus M3b) take about 22.5–28.5 weeks for one developer, each ending in something demonstrable. Ranges reflect real uncertainty, mostly in M0 (CLI behaviour) and M3 (editor feel). Art is deliberately late: until M6 the farm is coloured boxes and capsule-shaped farmers. M0–M3 are built and merged.

| Milestone | Theme | Effort (weeks) | Cumulative (weeks) | Demo moment |
| --- | --- | --- | --- | --- |
| M0 | Foundations and spikes | 1.5–2 | 1.5–2 | One real farmhand answers from a script |
| M1 | One farmhand, one plot | 2–2.5 | 3.5–4.5 | Type a task, get a note in the Brain |
| M2 | Engine and six Blueprints | 3–3.5 | 6.5–8 | A Bake-off with three farmhands |
| M3 | Build your own farm (done; editor replaced in M3b) | 3–4 | 9.5–12 | An original layout, built and run |
| M3b | Crew plans and the goal field | 1.5–2 | 11–14 | Brief a crew, watch the field ripen |
| M4 | Decide which way and Ask me before sending | 2.5–3 | 13.5–17 | Two bells, one approved, one rejected |
| M5 | The lead suggests plans, farmers learn, plans travel | 2.5–3 | 16–20 | A suggested plan and a learned habit |
| M6 | Schedule, the field's art, work mode | 3.5–4.5 | 19.5–24.5 | Monday's newsletter waiting at the gate |
| M7 | Hardening and public beta | 3–4 | 22.5–28.5 | A stranger installs and uses it |
| M8 (v2) | The Workshop: sandboxed SDLC on one repository | 4.5–6 | after v1 | A draft pull request from an approved plan |

- **With a second person** on art and frontend from M3, M3 and M6 overlap with M4 and M5, and the total falls to about four months.
- **Useful early.** Useful to its author from M2 (fixed Blueprints, no outbound actions); fully useful for personal work from M5. If the answer to Q1 is "personal only", stop after M5 and take only the schedule from M6: about 17.5 weeks.
- **After v1.** M8 (the Workshop) is v2. It is listed last, is not in the totals above, and starts only after the 0.9 beta.
- **Cut order if time runs short:** seasonal palettes and sound; ribbons; Brain graph; `ApiRunner`; "lead decides" mode for Decide which way; a second Talk it over round. **Never cut:** validator, budget caps, the approval protocol behind "Ask me before sending", work mode, recovery.

### M0 — Foundations and spikes (1.5–2 weeks)

**Goal:** prove the three riskiest assumptions and set up the project. **Depends on:** nothing.

**Scope**

- Workspace with `web`, `server`, `shared`; lint, tests, CI on every push.
- `AgentRunner` interface, `MockRunner`, and a first `ClaudeCodeRunner`.
- Spike 1: a headless run with a strict tool allowlist; capture streamed events and token usage.
- Spike 2: a connector read call from a headless run on the user's login.
- Spike 3: argument-level blocking of a tool call through a hook (for the Stall commit).
- Spike 4: an orthographic three.js grid with one clickable box at 60 fps.

**Deliverables:** repository; `docs/spikes.md` with findings and exact CLI flags; a decision on the 8.8 fallback.

**Acceptance criteria**

- `pnpm test` passes on a clean clone.
- A script runs one prompt through `ClaudeCodeRunner` and prints text, token usage and tool calls.
- A run whose allowlist excludes a tool demonstrably cannot call it (test asserts no such tool-call event).
- A run started with Bash on the allowlist is refused before any process is spawned.
- Spike 3 has a written yes/no result with evidence.

**Demo:** run a script that makes one real farmhand answer one question with web search, and see its token count.

### M1 — One farmhand, one plot (2–2.5 weeks)

**Goal:** the smallest end-to-end product: type a task, watch one farmhand do it, get a deliverable in the Brain. **Depends on:** M0.

**Scope**

- SQLite schema (8.3), event log, WebSocket event stream.
- Brain service: folder creation, FTS index, file watcher, safe writes.
- Fixed layout: Seed Shed → Plot → Barn (pass-through). No editor.
- Task bar, farm scene with boxes, one walking capsule, result panel, Notice Board panel.
- Farmhand files and prompt assembly (9.2); three farmhands.
- Accept and `revise:` (re-run only; no rule learning yet).

**Deliverables:** a runnable local app; engine unit tests on the mock runner.

**Acceptance criteria**

- From a clean install, a user completes a Solo job in under 2 minutes of their own time.
- The deliverable exists at `Brain/Jobs/<date>-<slug>/` with a `_board.md`.
- Killing the server mid-run and restarting resumes or cleanly retries; no duplicate deliverable.
- The Seed Shed's loaded notes are listed on the board.
- Token usage for the run is stored and displayed.

**Demo:** type "summarise what I know about X", watch a farmhand walk to a plot, and open the resulting note in your markdown editor.

### M2 — The engine and six Blueprints (3–3.5 weeks)

**Goal:** the full wave engine, running the six patterns as fixed Blueprints. **Depends on:** M1.

**Scope**

- Layout schema `tilth.layout/1`, validator (V01–V18), compiler (7.5) in `shared`.
- Node types: Plot, Barn (both modes), Inspector's Hut, Rain Gauge, Long Table.
- Waves, concurrency limit, messages with boundary delivery, loops, failure policies, partial results.
- Six Blueprints as JSON: Solo, Split & Merge, Relay, Maker + Checkers, Bake-off, Huddle.
- Blueprint picker; read-only rendering of any layout on the grid.
- Cost estimation, estimate dialog, per-job budget cap with pause.

**Deliverables:** the engine; a validator test corpus of at least 40 layouts; six Blueprints.

**Acceptance criteria**

- Each Blueprint completes on the mock runner in CI and on the real runner manually.
- The validator rejects 100% of the invalid corpus with the expected rule ID, including an unbounded loop, nested loops, a loop containing a Stall, and a write tool on a Plot.
- In Split & Merge with 3 plots, the three runs overlap in time (asserted from event timestamps).
- A wave-1 message to an agent with a wave-2 run appears in that run's prompt; one to an agent with no later run appears in the Barn's prompt.
- Maker + Checkers with scripted scores 2 then 5 performs exactly 2 maker runs; with 2, 2, 2 and `max_iterations: 2` it performs exactly 3 and sets the quality flag.
- A job with budget below its estimate pauses with `budget_cap` and spends no more than the cap plus one node.
- A Bake-off with one failing plot (`on_fail: skip`, `min_inputs: 2`) finishes `done_partial` and names the missing attempt.

**Demo:** pick "Bake-off", ask a pricing question, watch three farmhands work side by side, and read a memo saying which attempt won and why.

### M3 — Build your own farm (3–4 weeks)

**Goal:** the dynamic, game-style workflow builder, the heart of the product. **Depends on:** M2.

**Scope**

- Build mode: palette, drag to place, drag to connect, auto-routed paths, channels, move, delete, undo/redo.
- Config side panels for every M2 node type; rule-expression builder with dropdowns.
- Live validation with scarecrows; Start disabled on errors.
- Tidy (auto-layout), plan view toggle, dry run on the mock runner.
- Save as Blueprint; Blueprint library; duplicate and edit the starter six.
- Keyboard controls for every build action.

**Deliverables:** the editor; a Playwright interaction test suite.

**Acceptance criteria**

- A first-time test user builds "two plots → Long Table → Inspector → Barn" from an empty farm in under 5 minutes with only in-app hints.
- Every layout the editor lets the user start passes server-side validation (property test: at least 1,000 random edit sequences, zero browser/server disagreements).
- A backwards edge that is not a channel from a Rain Gauge cannot be drawn (asserted).
- Undo restores the exact prior layout JSON for 100 consecutive steps.
- A saved Blueprint reloads to an identical layout hash.
- A dry run of a 12-node layout completes in under 3 seconds and spends zero tokens.
- The whole build flow works by keyboard alone.

**Demo:** lay out a workflow nobody designed in advance, walk the fields to check it, run it for real and save it as your own Blueprint.

### M3b — Crew plans and the goal field (1.5–2 weeks)

**Goal:** replace building placement with the crew model (5.1–5.3): you brief a crew in plain steps and watch them work one field. **Depends on:** M3. Decided 2026-12-09 after the owner tried M3's Build mode; reasoning and mockups in [crew-model.md](crew-model.md).

**Kept from M3:** validator, compiler, undo/redo history, dry run, saved files and the library, the plan view as a fallback, keyboard-first editing and the Playwright suite. **Replaced:** the grid editor, the palette, port wiring, per-building side panels, Tidy and the building vocabulary in the UI.

**Scope**

- `tilth.plan/1` schema, `planToLayout()` and `layoutToPlan()` in `shared` (7.0); the six starters stored or derived as plans with plain names (Appendix A).
- Plan editor: goal, crew chips with roles, step cards (Do the work, Check, Talk it over, Put it together), hand-off lines, problems as sentences, cost in tokens with the one-farmer comparison.
- Watch view: one goal field, one row per farmer growing from seeds to ripe, the crew walking out of the farmhouse, crates for hand-offs, the checked row shrinking back on a send-back, "ready to harvest"; the crew feed ("What the crew is saying"). Placeholder art until M6.
- Plain words across the UI (section 4); tokens shown instead of buckets; practice run renamed and kept.
- Saved plans: save, open, duplicate, remove (to `_removed/`); starters read-only, Edit makes a copy. Existing saved M3 Blueprints that fit open as plans; others open read-only.

**Acceptance criteria**

- All six starters round-trip `layoutToPlan(planToLayout(p)) = p`, and `planToLayout` of each starter plan gives the same layout hash as the M2 Blueprint.
- Property test: at least 1,000 random plan edit sequences, zero disagreements between the browser's "ready to start" and the server's decision to start.
- Undo restores the exact prior plan for 100 consecutive steps.
- Keyboard only, from an empty plan: goal → Wren researches → Tansy drafts, checked by Fitch up to 2 times → Foreman puts it together → a real mock run that delivers.
- A first-time test user builds "two farmers side by side → talk it over → checked edit → put it together" in under 3 minutes with only in-app hints.
- The watch view shows each farmer's row reaching ripe in the order of their runs, and a send-back visibly shrinks the checked row (asserted from the rendered state, not pixels).
- No building name (Seed Shed, Plot, Barn, Inspector's Hut, Rain Gauge, Long Table, Crossroads, Market Stall) appears anywhere in the UI text (asserted by a text scan of the built app).

**Demo:** type a goal, pick "Make and check", swap Juniper for Fitch, start it, and watch the field ripen row by row until the Foreman calls the harvest.

### M4 — Decide which way and Ask me before sending (Crossroads and the Market Stall) (2.5–3 weeks)

**Goal:** branching and safe outbound actions. **Depends on:** M3; Spike 3 from M0.

**Scope**

- Crossroads (rule and judge modes), skipped-branch handling.
- Tool registry and connector classification screen.
- Market Stall: prepare, freeze, bell, edit, commit, receipt; approval expiry; browser notification.
- Enforcement tests for the hard rules in section 10.
- Local-only binding, request token, origin check.
- Usage-limit pause and resume.

**Deliverables:** two new step kinds in the plan editor (engine nodes `crossroads` and `market_stall`); approvals UI; a written security test report.

**Acceptance criteria**

- No test can cause a write tool call without an `approved` approval whose hash matches the call's arguments (at least 15 adversarial tests: injected instruction in a web page, payload edited after approval, expired approval, replayed approval).
- Rejecting at the bell ends that branch; the rest of the job completes.
- Editing the payload changes the hash, and the commit sends the edited version exactly.
- Rule-mode Crossroads routes correctly for every branch (table-driven test); in judge mode an off-list answer selects `default`.
- Importing a layout with any other `gate` value results in `gate: "user"`.
- With a real mail connector, Job A sends exactly one email after one approval, to a test address.
- Requests without the token, or from another origin, are refused.

**Demo:** run the product-launch layout, watch it take the "major" branch, hear two bells, approve one, reject the other, and find the receipt in the Brain.

### M5 — The lead suggests plans, farmers learn, plans travel (2.5–3 weeks)

**Goal:** the farm proposes workflows and improves with use. **Depends on:** M3b (suggestions open in the plan editor), M4 (suggestions may ask before sending).

**Scope**

- Lead planner (5.4): reuse a saved plan or write a new one as steps, validation, one repair, One farmer fallback.
- Suggested plan in the editor with Start, edit, Scrap.
- Standing rules: proposal, confirmation card, per-farmhand and farm-wide, consolidation at 20.
- Farmer editor: add, rename, retire; habits on cards ("things Wren remembers").
- Plan export and import with scrubbing and review.
- Estimate calibration from history; job-wide tier override.

**Deliverables:** planner with a 30-task evaluation set; learning flow; import/export.

**Acceptance criteria**

- On the 30-task set, 100% of planner outputs are valid layouts or fall back to Solo; no invalid plan reaches the engine.
- At least 24 of 30 proposals are judged "reasonable as proposed" by you (a judgement; the threshold is a target).
- No Foreman proposal exceeds the stricter limits in 5.4 (asserted).
- A confirmed rule appears in that farmhand's next prompt and no one else's; "Just this once" writes nothing.
- An exported Blueprint contains no task text, recipient addresses or absolute paths (asserted by scanning a seeded export).
- Export then import on a second clean install yields a layout that validates and runs.
- After 5 runs, the estimate range contains the actual cost in at least 4 of the next 5 runs on a fixed task.

**Demo:** type a goal, get a suggested plan from the Foreman, swap one farmer, start it, and later see your correction appear as a habit on that farmer's card.

### M6 — Schedule, the field's art and work mode (3.5–4.5 weeks)

**Goal:** scheduled work, honest progression, and the choice to switch the game off. **Depends on:** M2 for chores; M3–M5 for the game layer to reflect.

**Scope**

- Schedule: repeating jobs with cron-style schedules, "needs my OK", missed-chore handling (ask on start-up; never run a backlog silently), calendar view.
- Results log; harvest quality; farmer experience; a handful of ribbons (nothing to unlock).
- Art pass: the goal field and rows growing to harvest, farmhouse, farmer models, walk cycles, crates, bell at the gate, spending meter, seasonal palettes; sound with mute.
- Work mode (5.7); 1×/4×/skip animation control.
- Brain graph view; plan-usage gauge.
- First-run tutorial: three guided jobs (Solo, Split & Merge, build your own).

**Deliverables:** scheduler; game layer; art set; work mode; tutorial.

**Acceptance criteria**

- A chore scheduled one minute ahead starts within 60 seconds; with "needs my OK" it waits and does not start without approval.
- A scheduled job whose plan asks before sending cannot have "needs my OK" switched off.
- If the server was off at a chore's time, the user is asked on start-up and nothing runs until they answer.
- Every feature reachable in game mode is reachable in work mode (checklist verified by a Playwright run in work mode).
- With animation on skip, time from job finish to visible result is under 500 ms.
- No ribbon or level can be earned by a job that was not accepted (asserted).
- The scene holds 50 fps or better with a 6-step plan and 9 farmers on the field, on a 2020-era integrated-graphics laptop.
- A new user completes the tutorial in under 15 minutes.

**Demo:** leave the farm alone on Sunday night and find Monday's newsletter harvested and waiting at the field gate with the bell ringing, then flip to work mode and see the same job as a plain table.

### M7 — Hardening and public beta (3–4 weeks)

**Goal:** something a stranger can install and trust. **Depends on:** all previous.

**Scope**

- Installer or one-command start; first-run checks (CLI present, logged in, connectors found).
- Optional `ApiRunner` for users with an API key.
- Error messages for every failure in 8.6; diagnostics export with content redacted.
- Accessibility pass: plan view with screen reader, contrast, reduced motion.
- Documentation: crew and step guide, safety model, plan format.
- Ten community-style plans; licence and terms decided; name and trademark check.
- Soak test and a small closed beta before opening.

**Deliverables:** release 0.9 beta; docs site; licence file; issue templates.

**Acceptance criteria**

- A clean machine goes from download to first accepted Solo job in under 10 minutes, measured with 5 outside testers.
- A 48-hour soak with 6 chores on the mock runner shows no crash, no memory growth above 20%, and no stuck job.
- 100 consecutive mock jobs with random injected failures all end in a terminal state.
- All section 10 hard-rule tests pass in CI on the release build.
- Zero open defects classed "may act without approval" or "may lose Brain data".
- At least 5 closed-beta users each complete 10+ real jobs, and their top 10 problems are fixed or documented.
- Q1 and Q2 have written answers.

**Demo:** send a friend a link; they install it, build a small farm, and get real work back the same evening.

### M8 (v2) — The Workshop: a simple, sandboxed SDLC on one imported repository (4.5–6 weeks)

**Goal:** a farmhand can change code in one repository you imported, inside a fence, and the farm takes that change from a plan you approve to a draft pull request you approve. **Depends on:** all of v1 (M7), mainly the engine and budget caps (M2), the Market Stall protocol (M4) and recovery (M7).

**In the crew model,** the Workshop is a seventh step kind, *Build code*, done by a Builder farmer in a sandbox; in the watch view it is that farmer's row. The engine description below keeps its node and farm names. **This is v2, not part of v1.** It is planned only after the 0.9 beta is out, and it is not in the 22.5–28.5 week total. It lifts the first v1 non-goal ("no code execution or file access for agents") **for Workshop runs only**. Every other run in v2 keeps the v1 rule unchanged: Plots, Barns, Inspector's Huts, Long Tables and Market Stall runs still get no Bash and no file tools, and the runner still refuses them.

**Where the ideas come from.** The lifecycle is adapted from duckit, the owner's own software factory (`locle97/duckit`), which is not the reference project of the clean-room rule. Tilth takes its principles, not its code or its size:

| Taken from duckit | How Tilth uses it |
| --- | --- |
| A fresh agent session per phase, each with its own tool set | Four Workshop steps, each a separate run with its own allowlist |
| The app makes every git change; the agent names files and never runs git | The engine creates the branch, commits, pushes and opens the pull request |
| The app runs the project's checks itself and binds the result to the exact code tree | Check results are stored with the git tree hash; review and publish read that record, never an agent's claim |
| The reviewer reads from git objects, not the working folder | The review step gets a diff tool and no file tools |
| A written contract the owner approves before code is written, sealed by hash | A short change plan, approved at a bell, frozen with its SHA-256 |
| Stopping is a normal outcome; rework is capped | A "stuck" result goes to the user; at most 2 rework rounds |
| Dependencies are installed by the app, not the agent | The engine installs from the lockfile with install scripts off; adding a package needs the plan to name it |

Left out on purpose, to keep it simple: duckit's ticket board and thirteen statuses, intake and triage, black-box QA with a verification kit, mockup approval, project memory upkeep, release and monitoring. One Workshop job is one change on one repository.

**New terms**

| Farm term | Technical term | Notes |
| --- | --- | --- |
| Orchard | Imported repository | A local git checkout the user registers; one per Workshop job |
| Paddock | Sandbox work copy | A git worktree of the Orchard in Tilth's data folder, on its own branch; the only place a Workshop run can write |
| Workshop | Code work node | A macro node (like the Long Table) that runs the four steps below; shown as the "Build code" step |
| Change crate | Code change artifact | Branch name, commits, diff, tree hash and check results |

**The flow (one building, four steps)**

```mermaid
flowchart LR
  Seed["Seed Shed: the change you want"] --> Plan
  subgraph Workshop["Workshop (runs inside the Paddock)"]
    Plan["1 Plan: read-only run writes a change plan"] --> Bell1{{"Bell: approve the plan"}}
    Bell1 --> Build["2 Build: file tools in the Paddock, tests first"]
    Build --> Check["3 Check: the engine runs the named commands in the sandbox"]
    Check -->|fail, up to 2 rounds| Build
    Check --> Review["4 Review: a second farmhand reads the diff only"]
    Review -->|must-fix, same 2-round cap| Build
  end
  Review --> Stall["Market Stall: push branch and open draft pull request"]
  Stall --> Bell2{{"Bell: approve the exact diff"}}
```

1. **Plan.** A run with `Read`, `Glob` and `Grep` on the Paddock writes a change plan: what will change, acceptance criteria, the files it expects to touch, which named commands prove it, and any new package. The plan is frozen with its hash and rings a bell. Nothing is written to the repository before the user approves.
2. **Build.** A run with `Read`, `Glob`, `Grep`, `Edit` and `Write` on the Paddock, plus two Tilth tools: `run_command(name)` and `commit(paths, summary)`. It writes a failing test first where the plan has something testable, then the code. It cannot run git or a shell.
3. **Check.** No agent. The engine runs every check command the Orchard declares, in the sandbox, on the committed code, and stores exit codes, a log tail and the tree hash. A failure goes back to Build with the log tail.
4. **Review.** A different farmhand, with no file tools, reads the diff and the approved plan through a `read_diff` tool and returns a structured review against the acceptance criteria. Must-fix findings go back to Build.

The Workshop's output is a change crate. It leaves the farm only through a **Market Stall** with a new, engine-performed action, `repo_publish`: push the Paddock branch and open a draft pull request. The bell shows the full diff, the check results and the review. The frozen payload is the tree hash, so a branch that changed after approval is refused. Tilth never merges, never pushes to the base branch and never force-pushes.

**The fence: how file and command access is contained per repository**

Containment is layered, and each layer is tested on its own. The agent process itself is not trusted to stay in bounds.

| Layer | What it holds | How |
| --- | --- | --- |
| 1. Paddock | The user's own checkout is never touched | Work happens in a git worktree under Tilth's data folder (`paddocks/<orchard>/<job>`), on a branch `tilth/<job>-<slug>`. It is removed when the job is filed or cancelled |
| 2. File tools | Reads and writes stay inside the Paddock | The run's working directory is the Paddock. Permission rules allow file tools only there, and a `PreToolUse` guard resolves every path through symlinks and denies anything outside, plus `.git/`, `.claude/`, CI and hook folders, and files matched by a secrets pattern (`.env*`, key files). The guard fails closed (exit 2) and gets the M4 startup canary |
| 3. No shell for the agent | A farmhand never composes a command line | `Bash` stays forbidden, in v2 too. A Build run asks the engine to run a command by **name** (`test`, `lint`, `typecheck`, `build`) |
| 4. Named commands | Only commands the user approved can run | The Orchard's commands are read from the base branch at import and confirmed by the user on a setup screen, with their text hashed. A change to them inside the Paddock is not picked up, and a changed base branch asks again |
| 5. Command sandbox | A running test suite cannot reach the rest of the machine | The engine runs each command in an OS-level sandbox: writes limited to the Paddock and a temp folder, no read access to the home folder, no network by default (a per-Orchard domain allowlist for installs only), a scrubbed environment (no tokens, no Claude login, no SSH agent), and CPU, memory and time limits |
| 6. Git and GitHub | Credentials never enter the fence | Branch, commit, push and pull request are made by the engine, outside the sandbox, after approval. No run sees a git credential |
| 7. One Orchard per job | No cross-repository reach | A Workshop job is bound to one Orchard. Workshop runs get no connector tools and no web tools, so repository content cannot be sent anywhere by a tool |

**Layer 5 is the open engineering question, and the milestone starts with a spike on it.** Claude Code's own sandbox covers shell commands only (its file tools, hooks and MCP servers run outside it), and it runs on macOS, Linux and WSL2 but not on native Windows, which is the owner's machine. Because the engine, not the agent, runs commands in this design, Tilth can choose the sandbox itself. Three ways were considered:

| Approach | For | Against |
| --- | --- | --- |
| A. Give the agent Bash and switch on the CLI's built-in sandbox (duckit's way) | Least new code; the agent debugs freely | Unsandboxed on native Windows; file tools are outside it anyway; a free shell is hard to bound and to estimate |
| **B. Agent has no shell; the engine runs named commands in a sandbox it controls (chosen)** | Same behaviour on every OS; the allowlist is a list of names; results are the engine's own record; fits "the farm never acts behind your back" | The agent cannot run an ad-hoc command to debug; needs a sandbox executor per platform |
| C. Run the whole agent inside a container | Strongest wall | The Claude login would have to go inside the container, which is exactly what should stay out; heavy for a personal tool |

For B, the executor is a small interface with two implementations: an OS sandbox on macOS, Linux and WSL2, and a container (Docker or Podman, repository mounted, network off) elsewhere, including native Windows. **If neither is available, the Workshop does not open.** It never falls back to running commands unsandboxed.

**Scope**

- Spike 5: the sandbox executor on Windows (container and WSL2), macOS and Linux; a written result with escape tests.
- Orchards: import a local checkout, detect and confirm named commands, record the base branch; Paddock create, resume and clean-up.
- `WorkshopRunner` policy: a separate, explicit tool policy for Workshop steps. Hard rule 1 becomes "no Bash for any agent, ever; file tools only in a Workshop run, only inside its Paddock".
- A Tilth MCP server for Workshop runs with `run_command`, `commit` and `read_diff`.
- The `workshop` building (tenth in the catalogue), its validation rules and its cost estimate; the `repo_publish` Stall action.
- A "Code change" Blueprint: Seed Shed → Workshop → Market Stall.
- Plan view and farm scene support: step progress, check results and the diff in the bell dialog.

**Deliverables:** `docs/spikes.md` section for spike 5; Orchard setup screen; Workshop building and Blueprint; sandbox executor; updated safety documentation.

**Acceptance criteria**

- A Workshop run that tries to read or write outside its Paddock (absolute path, `..`, `~`, a symlink pointing out) is denied, and the file is untouched (contract test with the scripted fake API, as in M0).
- A Workshop run with `Bash` on its allowlist is refused before any process starts; so is any non-Workshop run with a file tool.
- A check command that tries to read `~/.ssh`, write outside the Paddock, or open a network connection fails inside the sandbox on each supported platform, and the attempt is logged.
- With no working sandbox executor, a Workshop job is refused at start with a plain reason, and no command runs.
- A command edited inside the Paddock (for example a changed `test` script) does not change what the engine runs without a new confirmation from the user.
- No commit exists on the Paddock branch before the plan is approved; nothing is pushed before the Stall bell is approved; a tree hash that differs from the approved one blocks the publish.
- The user's own checkout has the same `HEAD`, index and working tree before and after a job, including a cancelled one.
- After 2 failed rework rounds the job ends as `done_partial` with the branch kept locally and a "stuck" note, not a loop.
- Killing the server mid-Build and restarting resumes from the last commit in the Paddock.
- The estimate dialog shows a Workshop's worst-case runs (1 plan + 3 builds + 3 reviews) before start.

**Demo:** import a small repository, ask for "a function that returns the larger of two numbers, with a unit test", approve the plan, watch the checks go green on the farm, read the diff at the Market Stall and approve it, then open the draft pull request on GitHub. Then show a second job whose test tries to read a file outside the Paddock, and the sandbox refusing it.

**Open decisions for this milestone**

- Which sandbox executor is the default on native Windows: a container, or WSL2 (spike 5 decides; default: container).
- Whether a Build run may ever get an ad-hoc read-only command (for example running one test file). Default: no, named commands only, with an optional path argument validated by the engine.
- Whether Workshop jobs may be chores. Default: no in v2; a scheduled job that writes code is a later decision.

## 12. Risks and mitigations

| # | Risk | Likelihood | Impact | Mitigation |
| --- | --- | --- | --- | --- |
| R1 | Headless CLI behaviour (flags, stream format, usage reporting) differs from this design, or changes | Medium | High | M0 spikes; everything behind `AgentRunner`; pin and record the CLI version; contract tests against the real CLI |
| R2 | Argument-level enforcement at the Stall is not feasible | Medium | High | Decide in M0; fallback in 8.8; worst case the Stall only creates drafts (never sends) until solved |
| R3 | Subscription usage limits make multi-agent layouts impractical | Medium | High | Estimates, Solo comparison, Thrifty override, pause-and-resume on limit, concurrency default of 3 |
| R4 | Multi-agent layouts cost more without being better than Solo | High | Medium | Solo comparison in every estimate; planner biased towards Solo; per-Blueprint "accepted without revision" rate in the library |
| R5 | The plan model can't express a workflow someone needs | Low | Medium | Hand-written layouts still run (read-only in the editor); add a step kind only when a real job needs it |
| R6 | Art takes over the schedule | High | Medium | Boxes until M6; a fixed list of about 14 models; consider a properly licensed low-poly kit (Q5) |
| R7 | Over-gamification irritates serious users | Medium | Medium | Work mode from the same codebase; no compulsion mechanics (5.8) |
| R8 | Prompt injection through web or mail content | Medium | High | No write tools for workers; frozen payloads; highlighted unfamiliar recipients; honest statement of residual risk |
| R9 | Standing rules accumulate and conflict | Medium | Medium | Confirmation required; cap of 20; consolidation with a diff |
| R10 | Licence contamination from the reference project | Low | High | Clean-room rule; original names and art; no shared structure beyond the general idea |
| R11 | Claude subscription terms do not allow a distributed product to drive it | Unknown | High | Treat as open (Q2); `ApiRunner` as the alternative; resolve before M7 |
| R12 | Brain data loss or corruption | Low | High | Never overwrite; writes confined to four locations; recommend version control or backup for the Brain folder |
| R13 | Breaking schema changes after Blueprints are shared | Medium | Medium | Versioned schema identifier; a migration function per version from the first change |
| R14 | Solo-developer scope creep | High | Medium | Six step kinds, fixed; non-goals list; the cut order in section 11 |
| R15 | (v2) A check command or a test escapes the Paddock and reaches files, credentials or the network | Medium | High | Commands run only in the engine's sandbox with no network and a scrubbed environment; escape tests per platform; no sandbox, no Workshop |
| R16 | (v2) No usable sandbox on native Windows, the owner's platform | Medium | High | Spike 5 first; container executor as the Windows default; WSL2 as the alternative |
| R17 | (v2) Instructions hidden in repository files steer a Workshop run | Medium | Medium | Workshop runs hold no connector, web or git tools; the plan and the diff are both approved by the user; the reviewer sees only the diff |
| R18 | (v2) The Workshop grows into a full software factory | High | Medium | Four fixed steps, one repository per job, never merges; the left-out list in M8 |

## 13. Open questions

| # | Question | Why it matters | Default if unanswered |
| --- | --- | --- | --- |
| Q1 | Personal tool only, or a product for others (free, open source, or paid)? | Decides whether M6–M7 are needed, licensing, and how much onboarding to build | Personal-first; build so it could ship |
| Q2 | If distributed, rely on each user's Claude login, an API key, or both? Needs a check of Anthropic's current terms. | Determines the default runner and the cost story | Login for personal use; decide before M7 |
| Q3 | Local web app in the browser, or a packaged desktop app? | Packaging effort; background running for chores | Local web app; a tray launcher at M7 if chores need it |
| Q4 | Low-poly 3D with an orthographic camera (recommended), or 2.5D pixel art? | Art pipeline and skills; pixel art has more charm per asset but needs a consistent artist | Low-poly 3D |
| Q5 | Who makes the art: you, a commissioned artist, or a licensed asset kit? | The biggest schedule unknown in M6; any kit's licence must allow the intended use | Boxes until M6, then decide |
| Q6 | Which three connectors matter first? | The Stall and classification screen are tested against real ones | Mail, calendar, documents |
| Q7 | Should chores run when the app is closed? | Requires a background service | No; ask on next start |
| Q8 | A stricter mode where even Brain writes outside `Jobs/` need approval? | Some users will want it | Not in v1 |
| Q9 | Are eight farmhands enough to start, and do you want to name them? | Roster and art count | Eight plus the Foreman, names as in 9.1 |
| Q10 | A public Blueprint gallery eventually, or files only? | A gallery means hosting, moderation and a security review of shared prompts | Files only |
| Q11 | Support other model backends later? | The runner allows it; prompts and tool handling need per-backend work | Claude only for v1 |
| Q12 | Are the limits right: 4 concurrent runs, 30 runs per job, 3 loop iterations, 100 buckets per job? | They trade safety against ambition | As stated |
| Q13 | Is "Tilth" the name? | Needed before anything public | Working name only |
| Q14 | (v2) On native Windows, should Workshop commands run in a container or in WSL2? | Decides the sandbox executor and what the user must install | Container; decided by spike 5 |
| Q15 | (v2) May a Build run ask for anything beyond the named commands? | Debugging power against a smaller attack surface | No; names only, with a validated path argument |
| Q16 | (v2) Should the Workshop ever merge, or publish without a bell for low-risk changes? | Convenience against principle 3 | No; always a draft pull request behind a bell |

## Appendix A: the six starter plans

| Starter plan | As steps | Engine layout (Blueprint id) | Waves | Agent runs (worst case) |
| --- | --- | --- | --- | --- |
| One farmer | 1 farmer → lead passes it through | Seed Shed → Plot → Barn (pass-through) (`bp_solo`) | 2 | 1 |
| Split the work | 3 farmers side by side on different parts → lead puts it together | Seed Shed → 3 Plots → Barn (`bp_split_merge`) | 2 | 4 |
| Pass it along | Research → Draft → Edit → lead finishes | Seed Shed → Plot → Plot → Plot → Barn (`bp_relay`) | 4 | 4 |
| Make and check | Draft, checked by Juniper and Fitch, sent back up to 2 times → lead | Seed Shed → Plot → 2 Inspector's Huts → Rain Gauge (channel to Plot) → Barn (`bp_maker_checkers`) | 4 | 1 + 2 + 2 × (1 + 2) + 1 = 10 |
| Try three ways | 3 farmers side by side on the whole goal → lead picks the best | Seed Shed → 3 Plots (`board: inputs`) → Barn (`pick_or_blend`) (`bp_bake_off`) | 2 | 4 |
| Talk it over | 3 farmers side by side → talk it over once → lead puts it together | Seed Shed → 3 Plots → Long Table (1 round) → Barn (`bp_huddle`) | 3 | 7 |

A Solo Barn in pass-through mode makes no agent run when it has exactly one input and `mode: merge`; the engine files the Plot's output directly.

## Appendix B: event types

`job.created`, `job.planned`, `job.started`, `job.paused`, `job.resumed`, `job.finished`, `wave.started`, `wave.finished`, `node.ready`, `node.started`, `node.tool_call`, `node.progress`, `node.finished`, `node.failed`, `node.skipped`, `artifact.created`, `message.written`, `message.delivered`, `loop.retry`, `loop.exhausted`, `branch.chosen`, `approval.requested`, `approval.decided`, `budget.warning`, `budget.cap_reached`, `rule.proposed`, `rule.confirmed`.

Every event carries `seq`, `job_id`, `ts` and a small typed payload. The farm scene, the plan view and the Notice Board panel are all pure functions of this stream, which makes replaying a finished job free.
