import { useCallback, useEffect, useRef, useState } from "react";
import {
  SOLO_BLUEPRINT_ID,
  formatBuckets,
  isReviewable,
  parseReviseCommand,
  type BlueprintView,
  type FarmhandView,
  type JobDetail,
  type JobEvent,
  type JobSummary,
  type LiveMessage,
  type PlanSummary,
} from "@tilth/shared";
import { api, useStream } from "./api.ts";
import { farmView, statusLine } from "./farm-state.ts";
import { BoardPanel, EstimateDialog, EstimateLine, JobList, ResultPanel } from "./panels.tsx";
import { FarmScene } from "./scene/FarmScene.tsx";
import { PlanView } from "./scene/PlanView.tsx";
import { BuildMode, type BuildStatus } from "./build/BuildMode.tsx";
import { duplicateLayout, type Layout } from "@tilth/shared";

/** One line per persisted event, for the board's activity list. */
function describe(e: JobEvent): string | null {
  const t = new Date(e.ts).toLocaleTimeString();
  const d = e.data;
  switch (e.type) {
    case "notes.loaded":
      return `${t} Seed Shed loaded ${(d.notes as unknown[]).length} note(s)`;
    case "node.status":
      return d.status === "pending" ? null : `${t} ${d.nodeId} ${d.status}${d.attempt && Number(d.attempt) > 1 ? ` (attempt ${d.attempt})` : ""}`;
    case "tool.call":
      return `${t} tool: ${d.name}`;
    case "tool.refused":
      return `${t} tool refused: ${d.name}`;
    case "usage":
      return `${t} ${d.nodeId} used ${formatBuckets(Number(d.buckets))} buckets`;
    case "job.revise":
      return `${t} revision ${d.n}: ${d.note}`;
    case "job.accepted":
      return `${t} accepted → ${d.path}`;
    case "wave.started":
      return `${t} wave ${d.wave} started: ${(d.nodes as string[] | undefined)?.join(", ") ?? ""}`;
    case "message.written":
      return `${t} note ${d.from} → ${d.to}`;
    case "message.dropped":
      return `${t} ${d.dropped} extra note(s) dropped`;
    case "loop.retry":
      return `${t} ${d.gauge} sent the work back (pass ${Number(d.iteration) + 1})`;
    case "loop.exhausted":
      return `${t} ${d.gauge} ran out of passes`;
    case "budget.cap_reached":
      return `${t} paused at the budget cap`;
    case "budget.raised":
      return `${t} budget raised to ${d.budget}`;
    default:
      return null;
  }
}

export function App() {
  const [hands, setHands] = useState<FarmhandView[]>([]);
  const [agent, setAgent] = useState("pip");
  const [blueprints, setBlueprints] = useState<BlueprintView[]>([]);
  const [blueprint, setBlueprint] = useState(SOLO_BLUEPRINT_ID);
  const [plan, setPlan] = useState<PlanSummary | null>(null);
  /** "start": the estimate dialog before Start; "cap": just set the cap for the next job. */
  const [dialog, setDialog] = useState<"start" | "cap" | null>(null);
  const [cap, setCap] = useState<number | null>(null);
  const [task, setTask] = useState("");
  const [jobs, setJobs] = useState<JobSummary[]>([]);
  const [selected, setSelected] = useState<string | null>(null);
  const [job, setJob] = useState<JobDetail | null>(null);
  const [panel, setPanel] = useState<"result" | "board">("result");
  const [live, setLive] = useState<Record<string, string>>({});
  const [activity, setActivity] = useState<Record<string, string[]>>({});
  const [connected, setConnected] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [mode, setMode] = useState<"run" | "build">(() => (localStorage.getItem("tilth.mode") === "build" ? "build" : "run"));
  const [planView, setPlanView] = useState(false);
  const [build, setBuild] = useState<BuildStatus | null>(null);
  const [toLoad, setToLoad] = useState<{ layout: Layout; token: number } | null>(null);
  const selectedRef = useRef<string | null>(null);
  const refetchTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  useEffect(() => {
    selectedRef.current = selected;
  }, [selected]);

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

  useEffect(() => {
    api
      .farmhands()
      .then((h) => {
        setHands(h);
        if (h.length && !h.some((x) => x.id === "pip")) setAgent(h[0]!.id);
      })
      .catch((e: Error) => setError(e.message));
    api
      .blueprints()
      .then(setBlueprints)
      .catch((e: Error) => setError(e.message));
    api
      .jobs()
      .then((js) => {
        setJobs(js);
        if (js[0] && !selectedRef.current) setSelected(js[0].id);
      })
      .catch(() => {});
  }, []);

  useEffect(() => refreshJob(selected), [selected, refreshJob]);

  useEffect(() => {
    localStorage.setItem("tilth.mode", mode);
  }, [mode]);

  const refreshBlueprints = useCallback(() => {
    api
      .blueprints()
      .then(setBlueprints)
      .catch((e: Error) => setError(e.message));
  }, []);

  /** Run mode → Build mode with the chosen Blueprint: a starter is duplicated, a saved one edited in place. */
  const editBlueprint = () => {
    const b = blueprints.find((x) => x.id === blueprint);
    if (!b) return;
    const layout = b.source === "starter" ? duplicateLayout(b.layout, blueprints.map((x) => x.id)) : b.layout;
    setToLoad({ layout, token: Date.now() });
    setMode("build");
  };

  useEffect(() => {
    let live = true;
    api
      .estimate(blueprint, agent)
      .then((r) => live && setPlan(r.plan))
      .catch(() => live && setPlan(null));
    return () => {
      live = false;
    };
  }, [blueprint, agent]);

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
      const line = describe(e);
      if (line) setActivity((a) => ({ ...a, [e.jobId!]: [...(a[e.jobId!] ?? []), line].slice(-50) }));
      if (e.type === "job.created" || e.type === "job.status" || e.type === "usage") refreshJobs();
      if (e.type === "job.revise") setLive((l) => ({ ...l, [e.jobId!]: "" }));
      if (e.jobId === selectedRef.current) {
        clearTimeout(refetchTimer.current);
        refetchTimer.current = setTimeout(() => refreshJob(e.jobId), 80);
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

  const isSolo = mode === "run" && blueprint === SOLO_BLUEPRINT_ID;
  const start = (budget?: number) =>
    act(async () => {
      setDialog(null);
      const body =
        mode === "build" && build
          ? { task, layout: build.layout, ...(budget ? { budget } : {}) }
          : { task, blueprint, ...(isSolo ? { agent } : {}), ...(budget ? { budget } : {}) };
      const { id } = await api.createJob(body);
      setSelected(id);
      setPanel("result");
      setTask("");
      // The job runs its own copy of the layout; watching it happens in Run mode (§5.3).
      setMode("run");
    });

  const activePlan = mode === "build" ? (build?.plan ?? null) : plan;
  const submit = () => {
    const rev = parseReviseCommand(task);
    if (mode === "run" && rev !== null && job && isReviewable(job.status)) {
      return act(async () => {
        await api.revise(job.id, rev);
        setTask("");
      });
    }
    // The full estimate dialog appears for big jobs (design §8.7); small ones start at once with the default cap.
    if (mode === "build" && !build?.startable) return;
    if (activePlan?.needsDialog) {
      setDialog("start");
      return;
    }
    return start(cap ?? undefined);
  };

  const chosen = blueprints.find((b) => b.id === blueprint);
  const layout = job ? (job.layout ?? blueprints.find((b) => b.id === SOLO_BLUEPRINT_ID)?.layout ?? null) : (chosen?.layout ?? null);
  const view = farmView(job, layout);
  const hand = isSolo ? hands.find((h) => h.id === agent) : undefined;
  const revising = mode === "run" && parseReviseCommand(task) !== null && !!job && isReviewable(job.status);
  const startBlocked = mode === "build" && !build?.startable;

  return (
    <div className="app">
      <header className="taskbar">
        <strong className="brand">Tilth</strong>
        <div className="modes" role="group" aria-label="Mode">
          <button className={mode === "run" ? "sel" : ""} onClick={() => setMode("run")} aria-pressed={mode === "run"} data-testid="mode-run">
            Run
          </button>
          <button className={mode === "build" ? "sel" : ""} onClick={() => setMode("build")} aria-pressed={mode === "build"} data-testid="mode-build">
            Build
          </button>
        </div>
        {mode === "run" && (<>
        <select value={blueprint} onChange={(e) => {
            setBlueprint(e.target.value);
            setCap(null);
          }} aria-label="Blueprint" data-testid="blueprint" title={chosen?.description}>
          <optgroup label="Starter Blueprints">
            {blueprints
              .filter((b) => b.source !== "saved")
              .map((b) => (
                <option key={b.id} value={b.id}>
                  {b.name}
                </option>
              ))}
          </optgroup>
          {blueprints.some((b) => b.source === "saved") && (
            <optgroup label="Your Blueprints">
              {blueprints
                .filter((b) => b.source === "saved")
                .map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.name}
                  </option>
                ))}
            </optgroup>
          )}
        </select>
        <button type="button" onClick={editBlueprint} title="Open this Blueprint in Build mode" data-testid="edit-blueprint">
          Edit
        </button>
        </>)}
        {mode === "run" && isSolo && (
          <select value={agent} onChange={(e) => setAgent(e.target.value)} aria-label="Farmhand" data-testid="agent">
            {hands.map((h) => (
              <option key={h.id} value={h.id}>
                {h.name}, {h.role}
              </option>
            ))}
          </select>
        )}
        <form
          className="task-form"
          onSubmit={(e) => {
            e.preventDefault();
            if (task.trim()) void submit();
          }}
        >
          <input
            value={task}
            onChange={(e) => setTask(e.target.value)}
            placeholder={job && isReviewable(job.status) ? "A new task, or revise: what to change" : "What should the farm do? e.g. Summarise what I know about crop rotation"}
            aria-label="Task"
            data-testid="task"
          />
          <button
            className="primary"
            type="submit"
            disabled={busy || !task.trim() || startBlocked}
            title={startBlocked ? `Fix the farm's problems first: ${build?.firstError ?? ""}` : undefined}
            data-testid="start"
          >
            {revising ? "Revise" : "Start"}
          </button>
        </form>
        {mode === "run" && (
          <>
            <button type="button" onClick={() => setSelected(null)} title="Show the chosen Blueprint" data-testid="new-job">
              New job
            </button>
            <button type="button" onClick={() => setPlanView((v) => !v)} aria-pressed={planView} data-testid="run-plan-view">
              {planView ? "Farm view" : "Plan view"}
            </button>
          </>
        )}
        <span className={`dot ${connected ? "up" : "down"}`} title={connected ? "Connected" : "Reconnecting…"} />
      </header>
      <div className="estimate-line">
        {mode === "run" && chosen && <span className="muted">{chosen.description} </span>}
        {mode === "build" && build && startBlocked && <span className="bad-text">Start is off until the farm's problems are fixed. </span>}
        {activePlan ? <EstimateLine plan={activePlan} budget={cap} onEdit={() => setDialog("cap")} /> : <span className="muted">No estimate yet.</span>}
      </div>
      {mode === "build" ? (
        <BuildMode roster={hands} blueprints={blueprints} load={toLoad} onStatus={setBuild} onBlueprintsChanged={refreshBlueprints} />
      ) : (<>
      {hand && mode === "run" && (
        <div className="handcard" data-testid="handcard">
          <strong>{hand.name}</strong> · {hand.role} · tools: {hand.tools.length ? hand.tools.join(", ") : "none"}
          {hand.rules.length > 0 && <span className="muted"> · {hand.rules.length} standing rule{hand.rules.length === 1 ? "" : "s"}</span>}
          {hand.warnings.map((w) => (
            <div key={w} className="warn small">
              {w}
            </div>
          ))}
        </div>
      )}
      <main className="main">
        <section className="farm">
          {planView ? (
            <PlanView view={view} waves={job?.plan ? Object.fromEntries(Object.entries(job.plan.nodes).map(([k, v]) => [k, v.wave])) : chosen?.plan ? Object.fromEntries(Object.entries(chosen.plan.nodes).map(([k, v]) => [k, v.wave])) : undefined} />
          ) : (
            <FarmScene view={view} water={job ? `${formatBuckets(job.usage.buckets)} buckets` : "full"} onOpen={setPanel} />
          )}
          <div className="statusline" data-testid="status">
            {statusLine(job)}
          </div>
          <JobList jobs={jobs} selected={selected} onSelect={setSelected} />
        </section>
        <aside className="side">
          {error && (
            <div className="notice bad" role="alert">
              {error}
            </div>
          )}
          {job ? (
            <>
              <nav className="tabs">
                <button className={panel === "result" ? "sel" : ""} onClick={() => setPanel("result")}>
                  Result
                </button>
                <button className={panel === "board" ? "sel" : ""} onClick={() => setPanel("board")} data-testid="board-tab">
                  Notice Board
                </button>
              </nav>
              {panel === "result" ? (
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
                <BoardPanel job={job} activity={activity[job.id] ?? []} />
              )}
            </>
          ) : (
            <div className="panel-body muted">
              <p>
                Pick a Blueprint, type a task above and press Start. The farm shows the chosen layout: the farmhands gather matching notes from your Brain, work their buildings wave by wave,
                and bring the piece to the barn.
              </p>
              <p>Results land in your Brain folder under Jobs/. Accept files them in Inbox/.</p>
            </div>
          )}
        </aside>
      </main>
      </>)}
      {dialog && activePlan && (
        <EstimateDialog
          name={mode === "build" ? (build?.layout.name ?? "your farm") : (chosen?.name ?? "the job")}
          plan={activePlan}
          initial={cap ?? activePlan.budget}
          label={dialog === "start" ? "Start" : "Set cap"}
          onStart={(b) => {
            setCap(b);
            if (dialog === "start") void start(b);
            else setDialog(null);
          }}
          onClose={() => setDialog(null)}
        />
      )}
    </div>
  );
}
