/**
 * The plan editor (design §5.2): goal, crew, numbered steps, read top to
 * bottom like a recipe. No grid, ports or buildings: every control here edits
 * the plan, and `planToLayout()` makes the graph the engine runs.
 */
import { useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import {
  DEFAULT_GOOD_ENOUGH,
  MAX_CHECKERS,
  MAX_STEP_FARMERS,
  STEP_KIND_NAMES,
  addCheck,
  addChecker,
  addFarmer,
  addStep,
  addToCrew,
  canonicalJson,
  describeRule,
  handOffLine,
  moveStep,
  removeCheck,
  removeChecker,
  removeFarmer,
  removeFromCrew,
  removeStep,
  setGoal,
  setLead,
  setPlanFields,
  setTogether,
  tokensToBuckets,
  bucketsToTokens,
  updateCheck,
  updateChecker,
  updateFarmer,
  updateStep,
  type CrewPlan,
  type FarmhandView,
  type PlanProblem,
  type PlanStep,
  type WorkStep,
} from "@tilth/shared";
import { Avatar } from "./Avatar.tsx";
import { cap } from "../watch/field-state.ts";

export type Edit = (fn: (p: CrewPlan) => CrewPlan, coalesceKey?: string) => void;

const GOOD_ENOUGH: { label: string; rule: unknown }[] = [
  { label: "it scores 4 or more out of 5", rule: DEFAULT_GOOD_ENOUGH },
  { label: "it scores 5 out of 5", rule: { ">=": [{ var: "review.score" }, 5] } },
  { label: "it scores 3 or more out of 5", rule: { ">=": [{ var: "review.score" }, 3] } },
  { label: "it scores 4 or more and nothing blocks it", rule: { and: [{ ">=": [{ var: "review.score" }, 4] }, { "==": [{ var: "review.blocking" }, 0] }] } },
  { label: "the checker says it passes", rule: { "==": [{ var: "review.verdict" }, "pass"] } },
];

function goodEnoughIndex(rule: unknown): number {
  const c = canonicalJson(rule);
  return GOOD_ENOUGH.findIndex((g) => canonicalJson(g.rule) === c);
}

const pieceText = (s: string) => s;

export function PlanEditor({
  plan,
  edit,
  hands,
  problems,
  task,
  onTask,
  starterNote,
}: {
  plan: CrewPlan;
  edit: Edit;
  hands: FarmhandView[];
  problems: PlanProblem[];
  task: string;
  onTask: (t: string) => void;
  starterNote: string | null;
}) {
  const nameOf = (a: string) => hands.find((h) => h.id === a)?.name ?? cap(a);
  const roleOf = (a: string) => (a === plan.lead ? "lead" : (hands.find((h) => h.id === a)?.role ?? "farmer"));
  const notInCrew = hands.filter((h) => !plan.crew.includes(h.id));
  const listRef = useRef<HTMLOListElement>(null);

  const focusStep = (i: number) => {
    const el = listRef.current?.querySelector<HTMLElement>(`[data-step="${i}"]`);
    el?.focus();
  };
  const onCardKey = (e: KeyboardEvent<HTMLElement>, i: number) => {
    if (e.target !== e.currentTarget) return;
    if (e.altKey && (e.key === "ArrowUp" || e.key === "ArrowDown")) {
      e.preventDefault();
      const dir = e.key === "ArrowUp" ? -1 : 1;
      edit((p) => moveStep(p, i, dir));
      setTimeout(() => focusStep(i + dir), 0);
    } else if (e.key === "ArrowUp" || e.key === "ArrowDown") {
      e.preventDefault();
      focusStep(i + (e.key === "ArrowUp" ? -1 : 1));
    } else if (e.key === "Enter") {
      e.preventDefault();
      e.currentTarget.querySelector<HTMLElement>("input, textarea, select, button")?.focus();
    } else if (e.key === "Delete") {
      e.preventDefault();
      edit((p) => removeStep(p, i));
    }
  };

  const stepProblems = (i: number) => problems.filter((x) => x.step === i);

  return (
    <div className="plan-editor" data-testid="plan-editor">
      {starterNote && (
        <div className="notice info small" data-testid="starter-note">
          {starterNote}
        </div>
      )}
      <section className="goal-box">
        <label htmlFor="goal" className="cap-label">
          Goal
        </label>
        <textarea
          id="goal"
          rows={2}
          value={task}
          onChange={(e) => onTask(e.target.value)}
          placeholder="What do you want done? e.g. Write this week's market newsletter and get it ready to send"
          data-testid="goal"
        />
        <details className="goal-more">
          <summary>Notes from your Brain</summary>
          <label className="row small">
            Always include these notes (one path per line)
            <textarea
              rows={2}
              value={plan.goal.brain_notes.join("\n")}
              onChange={(e) =>
                edit(
                  (p) =>
                    setGoal(p, {
                      brain_notes: e.target.value
                        .split("\n")
                        .map((s) => s.trim())
                        .filter(Boolean),
                    }),
                  "goal.notes",
                )
              }
              data-testid="goal-notes"
            />
          </label>
          <label className="row small">
            Also look for
            <select
              value={plan.goal.brain_search.top_k}
              onChange={(e) => edit((p) => setGoal(p, { brain_search: { ...p.goal.brain_search, top_k: Number(e.target.value) } }))}
              data-testid="goal-search"
            >
              {[0, 1, 2, 3, 4, 5, 6, 7, 8].map((k) => (
                <option key={k} value={k}>
                  {k === 0 ? "no" : k} matching note{k === 1 ? "" : "s"}
                </option>
              ))}
            </select>
          </label>
        </details>
        {stepProblems(-1).map((x) => (
          <Problem key={x.message} p={x} />
        ))}
      </section>

      <h3 className="cap-label">The crew</h3>
      <ul className="crew" data-testid="crew">
        {plan.crew.map((a) => (
          <li key={a} className="crew-chip" data-testid={`crew-${a}`}>
            <Avatar agent={a} name={nameOf(a)} />
            <strong>{nameOf(a)}</strong> <span className="muted">{roleOf(a)}</span>
            {a !== plan.lead && (
              <button type="button" className="chip-x" onClick={() => edit((p) => removeFromCrew(p, a))} aria-label={`Take ${nameOf(a)} off the crew`}>
                ×
              </button>
            )}
          </li>
        ))}
        {notInCrew.length > 0 && (
          <li className="crew-add">
            <CrewAdd options={notInCrew} onAdd={(a) => edit((p) => addToCrew(p, a))} />
          </li>
        )}
      </ul>

      <h3 className="cap-label">How they work together</h3>
      <ol className="steps" ref={listRef}>
        {plan.steps.map((s, i) => (
          <li key={i} className="step-wrap">
            <div className="step-num" aria-hidden>
              {i + 1}
            </div>
            <section
              className={`step-card${stepProblems(i).some((x) => x.level === "error") ? " has-problem" : ""}`}
              tabIndex={0}
              data-step={i}
              data-testid={`step-${i}`}
              aria-label={`Step ${i + 1}: ${STEP_KIND_NAMES[s.kind]}`}
              onKeyDown={(e) => onCardKey(e, i)}
            >
              <header className="step-head">
                <StepTitle s={s} i={i} edit={edit} />
                <span className={`kind kind-${s.kind}`}>{s.kind === "put_together" ? "Lead finishes" : STEP_KIND_NAMES[s.kind]}</span>
                {s.kind !== "put_together" && (
                  <span className="step-tools">
                    <button type="button" className="icon" onClick={() => edit((p) => moveStep(p, i, -1))} disabled={i === 0} aria-label={`Move step ${i + 1} up`} title="Move up (Alt+↑)">
                      ↑
                    </button>
                    <button type="button" className="icon" onClick={() => edit((p) => moveStep(p, i, 1))} disabled={plan.steps[i + 1]?.kind === "put_together" || i === plan.steps.length - 1} aria-label={`Move step ${i + 1} down`} title="Move down (Alt+↓)">
                      ↓
                    </button>
                    <button type="button" className="icon" onClick={() => edit((p) => removeStep(p, i))} aria-label={`Remove step ${i + 1}`} title="Remove step">
                      ×
                    </button>
                  </span>
                )}
              </header>
              {s.kind === "work" && <WorkCard s={s} i={i} plan={plan} edit={edit} hands={hands} nameOf={nameOf} />}
              {s.kind === "talk_it_over" && (
                <p className="step-body">
                  Everyone in the step before reads everyone's work and revises their own{" "}
                  <select value={s.rounds} onChange={(e) => edit((p) => updateStep(p, i, { rounds: Number(e.target.value) }))} aria-label="How many rounds" data-testid={`rounds-${i}`}>
                    <option value={1}>once</option>
                    <option value={2}>twice</option>
                  </select>
                  .
                </p>
              )}
              {s.kind === "put_together" && (
                <div className="step-body">
                  <div className="row">
                    <select value={plan.lead} onChange={(e) => edit((p) => setLead(p, e.target.value))} aria-label="Who puts it together" data-testid="lead">
                      {hands.map((h) => (
                        <option key={h.id} value={h.id}>
                          {h.name}
                        </option>
                      ))}
                    </select>
                    <select value={s.mode} onChange={(e) => edit((p) => setTogether(p, { mode: e.target.value as "merge" | "pick_or_blend" }))} aria-label="How the lead puts it together" data-testid="together-mode">
                      <option value="merge">combines everything</option>
                      <option value="pick_or_blend">picks the best and says why</option>
                    </select>
                    <label className="small">
                      {" "}once at least{" "}
                      <select value={s.min_inputs} onChange={(e) => edit((p) => setTogether(p, { min_inputs: Number(e.target.value) }))} aria-label="Pieces the lead waits for" data-testid="min-inputs">
                        {[1, 2, 3, 4].map((n) => (
                          <option key={n} value={n}>
                            {n}
                          </option>
                        ))}
                      </select>
                      {s.min_inputs === 1 ? " piece arrives" : " pieces arrive"}
                    </label>
                  </div>
                  <textarea
                    rows={2}
                    value={s.piece ?? ""}
                    placeholder={`Anything the lead should do while putting it together. Leave empty to hand one piece over as it is.`}
                    onChange={(e) => edit((p) => setTogether(p, { piece: e.target.value || undefined }), `together.piece`)}
                    aria-label="What the lead should do"
                    data-testid="together-piece"
                  />
                </div>
              )}
              {stepProblems(i).map((x) => (
                <Problem key={x.message} p={x} />
              ))}
            </section>
            {i < plan.steps.length - 1 && <div className="handoff">↓ {handOffLine(plan, i, nameOf)}</div>}
          </li>
        ))}
        <li className="step-wrap ghost" aria-disabled>
          <div className="step-num" aria-hidden>
            {plan.steps.length + 1}
          </div>
          <section className="step-card ghost-card">
            <header className="step-head">
              <strong>Ask me before sending</strong>
              <span className="kind kind-ask">Needs my OK</span>
            </header>
            <p className="step-body muted">Show me the exact email and recipients. Send only after I approve. (arrives in M4)</p>
          </section>
        </li>
      </ol>
      <div className="add-step" role="group" aria-label="Add a step">
        <span>+ add a step:</span>
        <button type="button" onClick={() => edit((p) => addStep(p, "work"))} data-testid="add-work">
          Do the work
        </button>
        <button type="button" onClick={() => edit((p) => addStep(p, "talk_it_over"))} data-testid="add-talk">
          Talk it over
        </button>
        <button type="button" disabled title="Arrives in M4">
          Decide which way
        </button>
        <button type="button" disabled title="Arrives in M4">
          Ask me before sending
        </button>
      </div>

      <details className="plan-settings">
        <summary>Plan settings</summary>
        <label className="row">
          Name
          <input value={plan.name} onChange={(e) => edit((p) => setPlanFields(p, { name: e.target.value }), "name")} data-testid="plan-name" />
        </label>
        <label className="row">
          Description
          <input value={plan.description ?? ""} onChange={(e) => edit((p) => setPlanFields(p, { description: e.target.value || undefined }), "description")} />
        </label>
        <label className="row">
          Most farmer turns
          <input type="number" min={1} max={30} value={plan.limits.max_runs} onChange={(e) => edit((p) => setPlanFields(p, { limits: { ...p.limits, max_runs: Number(e.target.value) } }), "runs")} />
        </label>
        <label className="row">
          Never plan for more than
          <input
            type="number"
            min={10}
            step={10}
            value={Math.round(bucketsToTokens(plan.limits.max_buckets) / 1000)}
            onChange={(e) => edit((p) => setPlanFields(p, { limits: { ...p.limits, max_buckets: tokensToBuckets(Number(e.target.value) * 1000) } }), "buckets")}
          />
          k tokens
        </label>
      </details>
    </div>
  );
}

/** Pick a farmer, then Add: a select that acts on every keystroke would add the wrong farmer while you type. */
function CrewAdd({ options, onAdd }: { options: FarmhandView[]; onAdd: (agent: string) => void }) {
  const [v, setV] = useState("");
  return (
    <span className="row">
      <select aria-label="Farmer to add to the crew" value={v} onChange={(e) => setV(e.target.value)} data-testid="add-crew">
        <option value="">+ add a farmer</option>
        {options.map((h) => (
          <option key={h.id} value={h.id}>
            {h.name}, {h.role}
          </option>
        ))}
      </select>
      {v && (
        <button
          type="button"
          onClick={() => {
            onAdd(v);
            setV("");
          }}
          data-testid="add-crew-go"
        >
          Add
        </button>
      )}
    </span>
  );
}

function Problem({ p }: { p: PlanProblem }) {
  return (
    <div className={`problem ${p.level}`} role={p.level === "error" ? "alert" : undefined} data-testid="problem">
      {p.level === "error" ? "⚠ " : ""}
      {p.message}
    </div>
  );
}

function StepTitle({ s, i, edit }: { s: PlanStep; i: number; edit: Edit }): ReactNode {
  if (s.kind === "work" && s.farmers.length === 1)
    return (
      <input
        className="step-title"
        value={s.farmers[0]!.label ?? ""}
        placeholder={`Step ${i + 1}`}
        onChange={(e) => edit((p) => updateFarmer(p, i, 0, { label: e.target.value || undefined }), `label.${i}`)}
        aria-label={`Name of step ${i + 1}`}
        data-testid={`step-title-${i}`}
      />
    );
  if (s.kind === "work") return <strong className="step-title">{s.farmers.length ? "Side by side" : `Step ${i + 1}`}</strong>;
  return <strong className="step-title">{s.label ?? STEP_KIND_NAMES[s.kind]}</strong>;
}

function WorkCard({ s, i, plan, edit, hands, nameOf }: { s: WorkStep; i: number; plan: CrewPlan; edit: Edit; hands: FarmhandView[]; nameOf: (a: string) => string }) {
  const crewFirst = [...hands].sort((a, b) => Number(plan.crew.includes(b.id)) - Number(plan.crew.includes(a.id)));
  return (
    <div className="step-body">
      {s.farmers.map((f, fi) => (
        <div className="farmer-line" key={f.id}>
          <div className="row">
            {f.agent && <Avatar agent={f.agent} name={nameOf(f.agent)} />}
            <select value={f.agent ?? ""} onChange={(e) => edit((p) => updateFarmer(p, i, fi, { agent: e.target.value || undefined }))} aria-label={`Who does step ${i + 1}`} data-testid={`farmer-${i}-${fi}`}>
              <option value="">Pick a farmer…</option>
              {crewFirst.map((h) => (
                <option key={h.id} value={h.id}>
                  {h.name}, {h.role}
                </option>
              ))}
            </select>
            {s.farmers.length > 1 && (
              <input
                className="farmer-label"
                value={f.label ?? ""}
                placeholder="their part"
                onChange={(e) => edit((p) => updateFarmer(p, i, fi, { label: e.target.value || undefined }), `flabel.${f.id}`)}
                aria-label={`${f.agent ? nameOf(f.agent) : "This farmer"}'s part`}
              />
            )}
            {s.farmers.length > 1 && (
              <button type="button" className="icon" onClick={() => edit((p) => removeFarmer(p, i, fi))} aria-label={`Take ${f.agent ? nameOf(f.agent) : "this farmer"} off step ${i + 1}`}>
                ×
              </button>
            )}
          </div>
          <textarea
            rows={2}
            value={pieceText(f.piece)}
            onChange={(e) => edit((p) => updateFarmer(p, i, fi, { piece: e.target.value }), `piece.${f.id}`)}
            placeholder="What should they do? {{task}} stands for the goal."
            aria-label={`What ${f.agent ? nameOf(f.agent) : "this farmer"} should do`}
            data-testid={`piece-${i}-${fi}`}
          />
          {f.piece.includes("{{task}}") && <div className="muted small">{"{{task}}"} stands for the goal you type above.</div>}
          <details className="more">
            <summary>More</summary>
            <div className="row small">
              <label>
                Model
                <select value={f.model} onChange={(e) => edit((p) => updateFarmer(p, i, fi, { model: e.target.value as typeof f.model }))}>
                  <option value="standard">standard</option>
                  <option value="fast">fast</option>
                  <option value="deep">deep</option>
                  <option value="auto">their usual</option>
                </select>
              </label>
              <label>
                Tools
                <select
                  value={f.tools === undefined ? "usual" : f.tools.length ? "web" : "none"}
                  onChange={(e) => edit((p) => updateFarmer(p, i, fi, { tools: e.target.value === "usual" ? undefined : e.target.value === "web" ? ["web_search", "web_fetch"] : [] }))}
                >
                  <option value="usual">their usual</option>
                  <option value="none">none</option>
                  <option value="web">search the web</option>
                </select>
              </label>
              <label>
                If it fails
                <select value={f.on_fail} onChange={(e) => edit((p) => updateFarmer(p, i, fi, { on_fail: e.target.value as typeof f.on_fail }))}>
                  <option value="halt">stop the job</option>
                  <option value="skip">go on without it</option>
                  <option value="retry_then_skip">try again, then go on</option>
                </select>
              </label>
              <label>
                Time limit
                <select value={f.timeout_s} onChange={(e) => edit((p) => updateFarmer(p, i, fi, { timeout_s: Number(e.target.value) }))}>
                  {[60, 120, 300, 600, 900].map((t) => (
                    <option key={t} value={t}>
                      {t / 60} min
                    </option>
                  ))}
                </select>
              </label>
            </div>
          </details>
        </div>
      ))}
      {s.farmers.length < MAX_STEP_FARMERS && (
        <button type="button" className="add-farmer" onClick={() => edit((p) => addFarmer(p, i))} data-testid={`add-farmer-${i}`}>
          {s.farmers.length ? "+ another farmer side by side" : "+ a farmer for this step"}
        </button>
      )}
      {s.check ? (
        <div className="check-line" data-testid={`check-${i}`}>
          <span className="tick" aria-hidden>
            ✓
          </span>
          <div>
            {s.check.by.map((c, ci) => (
              <div className="row" key={c.id}>
                <select value={c.agent ?? ""} onChange={(e) => edit((p) => updateChecker(p, i, ci, { agent: e.target.value || undefined }))} aria-label={`Who checks step ${i + 1}`} data-testid={`checker-${i}-${ci}`}>
                  <option value="">Pick a checker…</option>
                  {crewFirst.map((h) => (
                    <option key={h.id} value={h.id}>
                      {h.name}
                    </option>
                  ))}
                </select>
                <strong>checks it</strong> for
                <input
                  value={c.angle ?? ""}
                  placeholder="what to look for, e.g. facts"
                  onChange={(e) => edit((p) => updateChecker(p, i, ci, { angle: e.target.value }), `angle.${c.id}`)}
                  aria-label={`What ${c.agent ? nameOf(c.agent) : "the checker"} checks for`}
                  data-testid={`angle-${i}-${ci}`}
                />
                {s.check!.by.length > 1 && (
                  <button type="button" className="icon" onClick={() => edit((p) => removeChecker(p, i, ci))} aria-label="Remove this checker">
                    ×
                  </button>
                )}
              </div>
            ))}
            <div className="row">
              It's good enough when
              <select
                value={goodEnoughIndex(s.check.good_enough)}
                onChange={(e) => {
                  const g = GOOD_ENOUGH[Number(e.target.value)];
                  if (g) edit((p) => updateCheck(p, i, { good_enough: g.rule }));
                }}
                aria-label="What good enough means"
                data-testid={`good-enough-${i}`}
              >
                {goodEnoughIndex(s.check.good_enough) < 0 && <option value={-1}>{s.check.good_enough === undefined ? "choose…" : describeRule(s.check.good_enough)}</option>}
                {GOOD_ENOUGH.map((g, gi) => (
                  <option key={gi} value={gi}>
                    {g.label}
                  </option>
                ))}
              </select>
              . If it isn't, it goes back to {s.farmers[0]?.agent ? nameOf(s.farmers[0].agent) : "the farmer"} with the fixes,
              <select value={s.check.send_back_max} onChange={(e) => edit((p) => updateCheck(p, i, { send_back_max: Number(e.target.value) }))} aria-label="Most times it goes back" data-testid={`send-back-${i}`}>
                <option value={1}>up to 1 time</option>
                <option value={2}>up to 2 times</option>
                <option value={3}>up to 3 times</option>
              </select>
              .
            </div>
            <div className="row small">
              If it never gets there:
              <select value={s.check.if_never} onChange={(e) => edit((p) => updateCheck(p, i, { if_never: e.target.value as "pass_with_flag" | "halt" | "ask_user" }))} aria-label="If it never passes">
                <option value="pass_with_flag">pass it on with a note</option>
                <option value="ask_user">ask me</option>
                <option value="halt">stop the job</option>
              </select>
              {s.check.by.length < MAX_CHECKERS && (
                <button type="button" className="link" onClick={() => edit((p) => addChecker(p, i, undefined, "another angle"))} data-testid={`add-checker-${i}`}>
                  + another checker
                </button>
              )}
              <button type="button" className="link" onClick={() => edit((p) => removeCheck(p, i))} data-testid={`remove-check-${i}`}>
                remove the check
              </button>
            </div>
          </div>
        </div>
      ) : (
        <button type="button" className="add-check" onClick={() => edit((p) => addCheck(p, i))} data-testid={`add-check-${i}`}>
          + add a check: someone reviews this step
        </button>
      )}
    </div>
  );
}
