import { useCallback, useEffect, useRef, useState } from "react";
import { formatBuckets, parseReviseCommand, type FarmhandView, type JobDetail, type JobEvent, type JobSummary, type LiveMessage } from "@tilth/shared";
import { api, useStream } from "./api.ts";
import { farmView, statusLine } from "./farm-state.ts";
import { BoardPanel, JobList, ResultPanel } from "./panels.tsx";
import { FarmScene } from "./scene/FarmScene.tsx";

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
    default:
      return null;
  }
}

export function App() {
  const [hands, setHands] = useState<FarmhandView[]>([]);
  const [agent, setAgent] = useState("pip");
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
      .jobs()
      .then((js) => {
        setJobs(js);
        if (js[0] && !selectedRef.current) setSelected(js[0].id);
      })
      .catch(() => {});
  }, []);

  useEffect(() => refreshJob(selected), [selected, refreshJob]);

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

  const submit = () =>
    act(async () => {
      const rev = parseReviseCommand(task);
      if (rev !== null && job?.status === "delivered") {
        await api.revise(job.id, rev);
      } else {
        const { id } = await api.createJob(task, agent);
        setSelected(id);
        setPanel("result");
      }
      setTask("");
    });

  const view = farmView(job);
  const hand = hands.find((h) => h.id === agent);

  return (
    <div className="app">
      <header className="taskbar">
        <strong className="brand">Tilth</strong>
        <select value={agent} onChange={(e) => setAgent(e.target.value)} aria-label="Farmhand" data-testid="agent">
          {hands.map((h) => (
            <option key={h.id} value={h.id}>
              {h.name}, {h.role}
            </option>
          ))}
        </select>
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
            placeholder={job?.status === "delivered" ? "A new task, or revise: what to change" : "What should the farm do? e.g. Summarise what I know about crop rotation"}
            aria-label="Task"
            data-testid="task"
          />
          <button className="primary" type="submit" disabled={busy || !task.trim()} data-testid="start">
            {parseReviseCommand(task) !== null && job?.status === "delivered" ? "Revise" : "Start"}
          </button>
        </form>
        <span className={`dot ${connected ? "up" : "down"}`} title={connected ? "Connected" : "Reconnecting…"} />
      </header>
      {hand && (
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
          <FarmScene view={view} water={job ? `${formatBuckets(job.usage.buckets)} buckets` : "full"} onOpen={setPanel} />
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
                />
              ) : (
                <BoardPanel job={job} activity={activity[job.id] ?? []} />
              )}
            </>
          ) : (
            <div className="panel-body muted">
              <p>Type a task above and press Start. Your farmhand gathers matching notes from your Brain, works the plot, and brings the piece to the barn.</p>
              <p>Results land in your Brain folder under Jobs/. Accept files them in Inbox/.</p>
            </div>
          )}
        </aside>
      </main>
    </div>
  );
}
