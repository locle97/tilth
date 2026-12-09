/**
 * Tilth's three screens (design §5.1): Plan (shape the crew and the steps),
 * Watch (see the crew work one goal field) and Results (read, accept or
 * revise harvests). Starting a job moves to Watch; a running job keeps its
 * own copy of the plan, so later edits don't change it.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  checkPlan,
  commitPlan,
  duplicatePlan,
  emptyPlan,
  fitSpending,
  isReviewable,
  planHistoryOf,
  redoPlan,
  summarisePlan,
  undoPlan,
  type BlueprintView,
  type CrewPlan,
  type FarmhandView,
  type JobDetail,
  type JobSummary,
  type LiveMessage,
  type PlanHistory,
  type RosterEntry,
} from "@tilth/shared";
import { api, useStream } from "./api.ts";
import { CostCard, DetailsPanel, EstimateDialog, JobList, ResultPanel } from "./panels.tsx";
import { PlanEditor, type Edit } from "./plan/PlanEditor.tsx";
import { PracticeRun } from "./plan/PracticeRun.tsx";
import { CrewFeed, GoalField, type Speed } from "./watch/GoalField.tsx";
import { crewFeed, fieldView, namesFrom, partName } from "./watch/field-state.ts";
import { planToLayout, plainWords } from "@tilth/shared";

type Screen = "watch" | "plan" | "results";
const DRAFT_KEY = "tilth.plan.draft";

function loadDraft(): PlanHistory {
  try {
    const raw = localStorage.getItem(DRAFT_KEY);
    if (raw) {
      const p = JSON.parse(raw) as CrewPlan;
      if (p && p.schema === "tilth.plan/1") return planHistoryOf(p);
    }
  } catch {
    /* a broken draft starts over */
  }
  return planHistoryOf(emptyPlan());
}

const isTyping = (t: EventTarget | null) => t instanceof HTMLElement && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.tagName === "SELECT" || t.isContentEditable);

export function App() {
  const [screen, setScreen] = useState<Screen>(() => (localStorage.getItem("tilth.screen") as Screen | null) ?? "plan");
  const [hands, setHands] = useState<FarmhandView[]>([]);
  const [library, setLibrary] = useState<BlueprintView[]>([]);
  const [history, setHistory] = useState<PlanHistory>(loadDraft);
  /** A library entry whose wiring plans cannot show: it opens read-only and can still run. */
  const [readOnly, setReadOnly] = useState<BlueprintView | null>(null);
  const [task, setTask] = useState(() => localStorage.getItem("tilth.goal") ?? "");
  const [budget, setBudget] = useState<number | null>(null);
  const [dialog, setDialog] = useState(false);
  const [practice, setPractice] = useState(false);
  const [jobs, setJobs] = useState<JobSummary[]>([]);
  const [selected, setSelected] = useState<string | null>(null);
  const [job, setJob] = useState<JobDetail | null>(null);
  const [resultTab, setResultTab] = useState<"harvest" | "details">("harvest");
  const [live, setLive] = useState<Record<string, string>>({});
  const [connected, setConnected] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [speed, setSpeed] = useState<Speed>(() => (localStorage.getItem("tilth.speed") as Speed | null) ?? "1x");
  const selectedRef = useRef<string | null>(null);
  const refetchTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const lastEdit = useRef<{ key: string; at: number } | null>(null);

  const plan = history.present;
  const names = useMemo(() => namesFrom(hands), [hands]);
  const roster: RosterEntry[] = useMemo(() => hands.map((h) => ({ id: h.id, tools: h.tools, preferredTier: h.preferredTier })), [hands]);
  const check = useMemo(() => (hands.length ? checkPlan(plan, { roster }) : null), [plan, roster, hands.length]);
  const summary = readOnly ? readOnly.plan : check?.plan ? summarisePlan(check.plan) : null;
  const starterIds = useMemo(() => new Set(library.filter((b) => b.source === "starter").map((b) => b.id)), [library]);

  useEffect(() => {
    selectedRef.current = selected;
  }, [selected]);
  useEffect(() => localStorage.setItem("tilth.screen", screen), [screen]);
  useEffect(() => localStorage.setItem("tilth.goal", task), [task]);
  useEffect(() => localStorage.setItem("tilth.speed", speed), [speed]);
  useEffect(() => localStorage.setItem(DRAFT_KEY, JSON.stringify(plan)), [plan]);

  const refreshJobs = useCallback(() => {
    api.jobs().then(setJobs).catch(() => {});
  }, []);
  const refreshJob = useCallback((id: string | null) => {
    if (!id) return;
    api
      .job(id)
      .then((j) => {
        if (selectedRef.current === id) setJob(j);
      })
      .catch((e: Error) => setError(e.message));
  }, []);
  const refreshLibrary = useCallback(() => {
    api
      .library()
      .then(setLibrary)
      .catch((e: Error) => setError(e.message));
  }, []);

  useEffect(() => {
    api
      .farmhands()
      .then(setHands)
      .catch((e: Error) => setError(e.message));
    refreshLibrary();
    api
      .jobs()
      .then((js) => {
        setJobs(js);
        if (js[0] && !selectedRef.current) setSelected(js[0].id);
      })
      .catch(() => {});
  }, [refreshLibrary]);

  useEffect(() => {
    refreshJob(selected);
  }, [selected, refreshJob]);

  const onMessage = useCallback(
    (m: LiveMessage) => {
      if (m.kind === "text") {
        setLive((l) => ({ ...l, [m.jobId]: ((l[m.jobId] ?? "") + (l[m.jobId] ? "\n\n" : "") + m.text).slice(-6000) }));
        return;
      }
      if (m.kind === "hello") {
        refreshJobs();
        refreshJob(selectedRef.current);
        return;
      }
      const e = m.event;
      if (!e.jobId) return;
      if (e.type === "job.created" || e.type === "job.status" || e.type === "usage") refreshJobs();
      if (e.type === "job.revise") setLive((l) => ({ ...l, [e.jobId!]: "" }));
      if (e.jobId === selectedRef.current) {
        clearTimeout(refetchTimer.current);
        refetchTimer.current = setTimeout(() => refreshJob(e.jobId), 60);
      }
    },
    [refreshJob, refreshJobs],
  );
  useStream(onMessage, setConnected);

  const act = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  /**
   * Every plan edit goes through here. Typing in one field within a moment
   * counts as one undo step. A starter stays as shipped: the first change
   * makes your own copy.
   */
  const edit: Edit = useCallback(
    (fn, key) => {
      setHistory((h) => {
        let next = fn(h.present);
        if (next === h.present) return h;
        next = fitSpending(next, { roster });
        if (starterIds.has(h.present.id)) {
          next = duplicatePlan(next, library.map((b) => b.id));
          setNotice(`Starter plans stay as they are, so your change went into a copy: "${next.name}".`);
        }
        const now = Date.now();
        const same = key && lastEdit.current?.key === key && now - lastEdit.current.at < 1500;
        lastEdit.current = key ? { key, at: now } : null;
        if (same) return { ...h, present: next, future: [] };
        return commitPlan(h, next);
      });
    },
    [starterIds, library, roster],
  );

  const openPlan = (b: BlueprintView) => {
    setBudget(null);
    setNotice(null);
    if (b.crew) {
      setReadOnly(null);
      setHistory((h) => commitPlan(h, b.crew!));
    } else setReadOnly(b);
    setScreen("plan");
  };
  const newPlan = () => {
    const taken = new Set(library.map((b) => b.id));
    let id = "my_plan";
    for (let i = 2; taken.has(id); i++) id = `my_plan_${i}`;
    setReadOnly(null);
    setNotice(null);
    setHistory((h) => commitPlan(h, emptyPlan(id, id === "my_plan" ? "My plan" : `My plan ${id.split("_").pop()}`)));
  };

  const savePlan = () =>
    act(async () => {
      const saved = await api.savePlan(plan);
      refreshLibrary();
      setNotice(`Saved "${saved.name}" to your plans.`);
    });

  const ready = readOnly ? !readOnly.issues.some((i) => i.level === "error") : !!check?.ok;
  const start = (b?: number) =>
    act(async () => {
      setDialog(false);
      const cap = b ?? budget ?? undefined;
      const body = readOnly ? { task, blueprint: readOnly.id, ...(cap ? { budget: cap } : {}) } : { task, plan, ...(cap ? { budget: cap } : {}) };
      const { id } = await api.createJob(body);
      setSelected(id);
      setResultTab("harvest");
      setScreen("watch");
    });
  const pressStart = () => {
    if (!task.trim()) {
      setError("Type a goal first: what do you want done?");
      document.getElementById("goal")?.focus();
      setScreen("plan");
      return;
    }
    if (!ready) return;
    if (summary?.needsDialog) setDialog(true);
    else void start();
  };

  // Keyboard (§5.2): Ctrl+Z / Ctrl+Shift+Z undo and redo, Ctrl+S saves, D starts a practice run.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (screen !== "plan" || readOnly) return;
      const mod = e.ctrlKey || e.metaKey;
      if (mod && e.key.toLowerCase() === "z") {
        e.preventDefault();
        lastEdit.current = null;
        setHistory((h) => (e.shiftKey ? redoPlan(h) : undoPlan(h)));
      } else if (mod && e.key.toLowerCase() === "y") {
        e.preventDefault();
        setHistory(redoPlan);
      } else if (mod && e.key.toLowerCase() === "s") {
        e.preventDefault();
        void savePlan();
      } else if (!mod && !e.altKey && e.key.toLowerCase() === "d" && !isTyping(e.target) && !practice) {
        e.preventDefault();
        setPractice(true);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  const watchedLayout = job?.layout ?? (readOnly ? readOnly.layout : check?.layout ?? (() => {
    try {
      return planToLayout(plan);
    } catch {
      return null;
    }
  })());
  const view = fieldView(job, watchedLayout, names, task);
  const feed = crewFeed(job, names);
  const firstError = check?.problems.find((p) => p.level === "error")?.message;

  return (
    <div className="app">
      <header className="topbar">
        <strong className="brand">Tilth</strong>
        <nav className="screens" role="tablist" aria-label="Screens">
          {(["watch", "plan", "results"] as Screen[]).map((s) => (
            <button key={s} role="tab" className={screen === s ? "sel" : ""} aria-selected={screen === s} onClick={() => setScreen(s)} data-testid={`screen-${s}`}>
              {s === "watch" ? "Watch" : s === "plan" ? "Plan" : "Results"}
            </button>
          ))}
        </nav>
        <span className="grow" />
        {screen === "plan" && (
          <>
            <button type="button" onClick={newPlan} data-testid="new-plan">
              New plan
            </button>
            {!readOnly && (
              <button type="button" onClick={() => void savePlan()} disabled={busy} title="Save plan (Ctrl+S)" data-testid="save-plan">
                Save plan
              </button>
            )}
            {!readOnly && (
              <button type="button" onClick={() => setPractice(true)} title="Practice run (D)" data-testid="practice-run">
                Practice run (free)
              </button>
            )}
          </>
        )}
        {screen === "watch" && job && (job.status === "running" || job.status === "planned") && (
          <button type="button" onClick={() => act(() => api.cancel(job.id))} data-testid="stop">
            Stop
          </button>
        )}
        {screen !== "results" && (
          <button className="primary" type="button" onClick={pressStart} disabled={busy || !ready || !hands.length} title={!ready ? `Fix this first: ${firstError ?? "the plan has problems"}` : "Start the job"} data-testid="start">
            Start
          </button>
        )}
        <span className={`dot ${connected ? "up" : "down"}`} title={connected ? "Connected" : "Reconnecting…"} />
      </header>
      {error && (
        <div className="notice bad banner" role="alert" data-testid="error">
          {error}{" "}
          <button className="link" onClick={() => setError(null)}>
            dismiss
          </button>
        </div>
      )}

      {screen === "plan" && (
        <main className="main">
          <section className="left scroll">
            {readOnly ? (
              <ReadOnlyPlan view={readOnly} task={task} onTask={setTask} names={names} />
            ) : (
              <PlanEditor plan={plan} edit={edit} hands={hands} problems={check?.problems ?? []} task={task} onTask={setTask} starterNote={notice} />
            )}
          </section>
          <aside className="right scroll">
            <CostCard plan={summary} budget={budget} onBudget={setBudget} />
            <div className={`card ready ${ready ? "ok" : "bad"}`} data-testid="readiness">
              {ready ? (
                <>✓ Ready to start. {readOnly ? "This plan runs as it is." : "Every step has a farmer and every check has a limit."}</>
              ) : (
                <>
                  <strong>Not ready yet.</strong>
                  <ul>
                    {(check?.problems ?? [])
                      .filter((p) => p.level === "error")
                      .slice(0, 6)
                      .map((p) => (
                        <li key={`${p.step}|${p.message}`}>{p.message}</li>
                      ))}
                  </ul>
                </>
              )}
            </div>
            <h3 className="cap-label">Starter plans</h3>
            <ul className="library" data-testid="starters">
              {library
                .filter((b) => b.source === "starter")
                .map((b) => (
                  <li key={b.id}>
                    <button className={`lib-item${plan.id === b.id && !readOnly ? " sel" : ""}`} onClick={() => openPlan(b)} title={b.description} data-testid={`starter-${b.id}`}>
                      <strong>{b.name}</strong> <span className="muted">· {b.description.split(/[.;:]/)[0]}</span>
                    </button>
                  </li>
                ))}
            </ul>
            <h3 className="cap-label">Your plans</h3>
            <ul className="library" data-testid="saved-plans">
              {library.filter((b) => b.source === "saved").length === 0 && <li className="muted small">Plans you save (Ctrl+S) show up here.</li>}
              {library
                .filter((b) => b.source === "saved")
                .map((b) => (
                  <li key={b.id} className="row">
                    <button className={`lib-item${(readOnly?.id ?? plan.id) === b.id ? " sel" : ""}`} onClick={() => openPlan(b)} data-testid={`saved-${b.id}`}>
                      <strong>{b.name}</strong>
                      {!b.crew && <span className="muted small"> · read-only</span>}
                    </button>
                    <button
                      className="icon"
                      title="Remove (kept in Blueprints/_removed in your Brain)"
                      aria-label={`Remove ${b.name}`}
                      onClick={() =>
                        act(async () => {
                          await api.removePlan(b.id);
                          refreshLibrary();
                        })
                      }
                    >
                      ×
                    </button>
                  </li>
                ))}
            </ul>
            <p className="muted small">Keys: ↑ ↓ move between steps, Enter edits a step, Alt+↑ ↓ moves it, Ctrl+Z / Ctrl+Shift+Z undo and redo, Ctrl+S saves, D starts a practice run.</p>
          </aside>
        </main>
      )}

      {screen === "watch" && (
        <main className="main">
          <section className="left watch">
            <GoalField
              view={view}
              speed={speed}
              onSpeed={setSpeed}
              onHarvest={() => {
                setResultTab("harvest");
                setScreen("results");
              }}
            />
            {!job && <p className="muted center">This is the field for the plan on the Plan screen. Type a goal there and press Start.</p>}
          </section>
          <aside className="right scroll">
            <CrewFeed entries={feed} />
            {job && (
              <div className="small muted spend" data-testid="spend">
                Spending: {job.usage.buckets ? `${Math.round((job.usage.buckets / job.budget) * 100)}% of the limit` : "nothing yet"}
              </div>
            )}
          </aside>
        </main>
      )}

      {screen === "results" && (
        <main className="main">
          <section className="results-list scroll">
            <h3 className="cap-label">Results</h3>
            <JobList jobs={jobs} selected={selected} onSelect={setSelected} />
          </section>
          <section className="results-body scroll">
            {job ? (
              <>
                <nav className="tabs">
                  <button className={resultTab === "harvest" ? "sel" : ""} onClick={() => setResultTab("harvest")} data-testid="tab-harvest">
                    Harvest
                  </button>
                  <button className={resultTab === "details" ? "sel" : ""} onClick={() => setResultTab("details")} data-testid="tab-details">
                    Behind the scenes
                  </button>
                </nav>
                {resultTab === "harvest" ? (
                  <ResultPanel
                    job={job}
                    liveText={live[job.id] ?? ""}
                    busy={busy}
                    onAccept={() => act(() => api.accept(job.id))}
                    onRevise={(note) => act(() => api.revise(job.id, note))}
                    onCancel={() => act(() => api.cancel(job.id))}
                    onResume={() => act(() => api.resume(job.id))}
                    onRaise={(b) => act(() => api.setBudget(job.id, b))}
                    onFinish={() => act(() => api.finish(job.id))}
                  />
                ) : (
                  <DetailsPanel job={job} names={names} />
                )}
                {isReviewable(job.status) && <p className="muted small panel-body">Accept files the harvest in your Brain's Inbox. Revise sends it back to the lead with your note.</p>}
              </>
            ) : (
              <p className="muted panel-body">Pick a harvest on the left.</p>
            )}
          </section>
        </main>
      )}

      {dialog && summary && <EstimateDialog name={readOnly?.name ?? plan.name} plan={summary} initial={budget ?? summary.budget} onStart={(b) => { setBudget(b); void start(b); }} onClose={() => setDialog(false)} />}
      {practice && !readOnly && <PracticeRun plan={plan} names={names} onClose={() => setPractice(false)} />}
    </div>
  );
}

/** A saved file with wiring the plan editor cannot show (§7.0): it still runs, read-only. */
function ReadOnlyPlan({ view, task, onTask, names }: { view: BlueprintView; task: string; onTask: (t: string) => void; names: ReturnType<typeof namesFrom> }) {
  const waves = view.plan?.waves.slice(1) ?? [];
  return (
    <div className="plan-editor" data-testid="read-only">
      <section className="goal-box">
        <label htmlFor="goal" className="cap-label">
          Goal
        </label>
        <textarea id="goal" rows={2} value={task} onChange={(e) => onTask(e.target.value)} data-testid="goal" />
      </section>
      <div className="notice info">
        <strong>{view.name}</strong> opens read-only: {view.readOnlyReason} You can still start it as it is.
      </div>
      <ol className="steps">
        {waves.map((w, i) => (
          <li key={i} className="step-wrap">
            <div className="step-num">{i + 1}</div>
            <section className="step-card">
              {w.map((id) => {
                const agent = view.plan?.nodes[id]?.agent;
                return (
                  <div key={id}>
                    {agent ? <strong>{names(agent).name}: </strong> : null}
                    {partName(view.layout, id, names)}
                  </div>
                );
              })}
            </section>
          </li>
        ))}
      </ol>
      {view.issues
        .filter((i) => i.level === "error")
        .map((i) => (
          <div className="problem error" key={i.message}>
            {plainWords(i.message)}
          </div>
        ))}
    </div>
  );
}
