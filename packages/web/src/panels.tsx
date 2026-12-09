import { useState } from "react";
import Markdown from "react-markdown";
import { bucketsToTokens, formatTokens, isReviewable, tokensToBuckets, totalInputTokens, type JobDetail, type JobSummary, type PlanSummary, type Range } from "@tilth/shared";
import { partName, statusText, type Names } from "./watch/field-state.ts";

const n = (x: number) => x.toLocaleString();
const time = (iso: string | null) => (iso ? new Date(iso).toLocaleString([], { dateStyle: "short", timeStyle: "short" }) : "");
export const tokenRange = (r: Range) => `${formatTokens(r.low)} – ${formatTokens(r.high)}`;
const stripFrontMatter = (s: string) => s.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n\r?\n?/, "");

/** The harvest: read it, accept it or ask for changes (§5.1 Results). */
export function ResultPanel({
  job,
  liveText,
  onAccept,
  onRevise,
  onCancel,
  onResume,
  onRaise,
  onFinish,
  busy,
}: {
  job: JobDetail;
  liveText: string;
  onAccept: () => void;
  onRevise: (note: string) => void;
  onCancel: () => void;
  onResume: () => void;
  onRaise: (buckets: number) => void;
  onFinish: () => void;
  busy: boolean;
}) {
  const [note, setNote] = useState("");
  const [raise, setRaise] = useState("");
  const running = job.status === "running" || job.status === "planned";
  const raiseBuckets = tokensToBuckets(Number(raise) * 1000);
  return (
    <div className="panel-body" data-testid="result-panel">
      <h3 className="result-title">{job.task}</h3>
      <div className="muted small">
        {job.blueprintName ?? "One farmer"} · {statusText(job)} · used {formatTokens(job.usage.buckets)} tokens
      </div>
      {running && (
        <div className="live">
          <div className="muted">The crew is working… {liveText ? "here's what they're writing:" : ""}</div>
          {liveText && <pre className="live-text">{liveText}</pre>}
          <button onClick={onCancel} disabled={busy}>
            Stop the job
          </button>
        </div>
      )}
      {job.status === "paused" && job.pauseReason === "budget_cap" && (
        <form
          className="notice warn"
          data-testid="budget-cap"
          onSubmit={(e) => {
            e.preventDefault();
            if (raiseBuckets > job.budget) onRaise(raiseBuckets);
          }}
        >
          <div>{job.error ?? `The next turn would go past the spending limit (${formatTokens(job.usage.buckets)} of ${formatTokens(job.budget)} tokens used).`}</div>
          <div className="row">
            <input
              type="number"
              min={Math.round(bucketsToTokens(job.budget) / 1000)}
              step="10"
              value={raise}
              onChange={(e) => setRaise(e.target.value)}
              placeholder={String(Math.ceil((bucketsToTokens(job.budget) * 1.5) / 1000))}
              aria-label="New spending limit in thousands of tokens"
              data-testid="raise-input"
            />
            k tokens
            <button type="submit" disabled={busy || !(raiseBuckets > job.budget)} data-testid="raise">
              Raise the limit and go on
            </button>
          </div>
          <div className="row">
            <button type="button" onClick={onFinish} disabled={busy} data-testid="finish-early">
              Finish with what exists
            </button>
            <button type="button" onClick={onCancel} disabled={busy}>
              Stop
            </button>
          </div>
        </form>
      )}
      {job.status === "paused" && job.pauseReason !== "budget_cap" && (
        <div className="notice warn">
          {job.error}
          <div>
            <button onClick={onResume} disabled={busy}>
              {job.pauseReason === "ask_user" ? "Accept the work as it is" : "Resume"}
            </button>{" "}
            <button onClick={onCancel} disabled={busy}>
              Stop
            </button>
          </div>
        </div>
      )}
      {job.partial && (job.partial.missing.length > 0 || job.partial.flags.length > 0) && (
        <div className="notice warn" data-testid="partial">
          <strong>Partial harvest.</strong>
          {job.partial.missing.length > 0 && (
            <ul>
              {job.partial.missing.map((m) => (
                <li key={m.node}>
                  Missing {m.label}: {m.reason}
                </li>
              ))}
            </ul>
          )}
          {job.partial.flags.length > 0 && <div>Notes: {job.partial.flags.map((f) => f.replace(/_/g, " ")).join(", ")}</div>}
        </div>
      )}
      {job.status === "failed" && <div className="notice bad">{job.error}</div>}
      {job.deliverable && (
        <>
          <div className="muted small">
            In your Brain under {job.folder}/ · {job.deliverable.words} words
            {job.acceptedPath ? ` · accepted and filed as ${job.acceptedPath}` : ""}
          </div>
          <article className="deliverable" data-testid="deliverable">
            <Markdown>{stripFrontMatter(job.deliverable.text)}</Markdown>
          </article>
        </>
      )}
      {isReviewable(job.status) && (
        <form
          className="verdict"
          onSubmit={(e) => {
            e.preventDefault();
            if (note.trim()) {
              onRevise(note);
              setNote("");
            }
          }}
        >
          <button type="button" className="primary" onClick={onAccept} disabled={busy} data-testid="accept">
            Accept
          </button>
          <input value={note} onChange={(e) => setNote(e.target.value)} placeholder="What should change?" aria-label="What should change" data-testid="revise-note" />
          <button type="submit" disabled={busy || !note.trim()}>
            Revise
          </button>
        </form>
      )}
    </div>
  );
}

/** Behind the scenes: what each farmer did, in plain words. */
export function DetailsPanel({ job, names }: { job: JobDetail; names: Names }) {
  const crew = [...new Set(job.nodeRuns.map((r) => r.agent).filter((a): a is string => !!a))];
  return (
    <div className="panel-body" data-testid="details">
      <dl className="facts">
        <dt>Goal</dt>
        <dd>{job.task}</dd>
        <dt>Plan</dt>
        <dd>{job.blueprintName ?? "One farmer"}</dd>
        <dt>Crew</dt>
        <dd>{crew.map((a) => names(a).name).join(", ") || names(job.agent).name}</dd>
        <dt>Status</dt>
        <dd>{statusText(job)}</dd>
        <dt>Spending</dt>
        <dd data-testid="job-usage" title={`${n(job.usage.inputTokens)} fresh input + ${n(job.usage.cacheReadTokens)} cache read + ${n(job.usage.cacheWriteTokens)} cache write; ${n(job.usage.outputTokens)} output`}>
          {formatTokens(job.usage.buckets)} of {formatTokens(job.budget)} tokens{job.estimate ? ` · estimate ${tokenRange(job.estimate)}` : ""}
        </dd>
        <dt>Folder</dt>
        <dd>{job.folder}/</dd>
      </dl>
      <h4>Notes the crew read</h4>
      {job.loadedNotes.length ? (
        <ul className="notes" data-testid="loaded-notes">
          {job.loadedNotes.map((note) => (
            <li key={note.path}>
              {note.title}{" "}
              <span className="muted small">
                {note.path} · {note.via === "pinned" ? "always included" : "matched the goal"} · ~{n(note.tokens)} tokens{note.truncated ? " · cut" : ""}
              </span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="muted">{job.nodeRuns.some((r) => r.nodeType === "seed_shed" && r.status === "succeeded") ? "No notes in your Brain matched this goal." : "Not read yet."}</p>
      )}
      <h4>Turns</h4>
      <table className="runs">
        <thead>
          <tr>
            <th>What</th>
            <th>Who</th>
            <th>Try</th>
            <th>Status</th>
            <th>Tokens</th>
          </tr>
        </thead>
        <tbody>
          {job.nodeRuns.map((r) => (
            <tr key={r.id} title={r.error ?? ""}>
              <td>{partName(job.layout, r.nodeId, names)}</td>
              <td>{r.agent ? names(r.agent).name : ""}</td>
              <td>
                {r.iteration + 1}
                {r.revision ? ` (revision ${r.revision})` : ""}
              </td>
              <td className={`st-${r.status}`}>
                {plainRunStatus(r.status)}
                {runNote(r.meta)}
                {r.toolCalls.length ? ` · used ${[...new Set(r.toolCalls.map((t) => t.name))].join(", ")}` : ""}
              </td>
              <td>{r.agent ? `${n(totalInputTokens(r.usage) + r.usage.outputTokens)} (${formatTokens(r.usage.buckets)} counted)` : ""}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {job.revisionNotes.length > 0 && (
        <>
          <h4>Changes you asked for</h4>
          <ol>
            {job.revisionNotes.map((r) => (
              <li key={r.n}>{r.note}</li>
            ))}
          </ol>
        </>
      )}
    </div>
  );
}

const plainRunStatus = (s: string) => ({ pending: "waiting", running: "working", succeeded: "done", failed: "failed", skipped: "skipped", cancelled: "stopped" })[s] ?? s;

function runNote(meta: Record<string, unknown>): string {
  const bits: string[] = [];
  const review = meta.review as { score?: number | null; verdict?: string } | undefined;
  if (review && typeof review.score === "number") bits.push(`score ${review.score} of 5`);
  if (meta.outcome === "retry") bits.push("sent it back");
  if (meta.outcome === "pass") bits.push("good enough");
  if (meta.outcome === "exhausted") bits.push("passed on with a note");
  if (meta.passThrough) bits.push("handed over as it is");
  if (typeof meta.reason === "string") bits.push(meta.reason);
  return bits.length ? ` · ${bits.join(", ")}` : "";
}

/** The cost card on the plan screen (§5.2): tokens, low to high, and one farmer alone. */
export function CostCard({ plan, budget, onBudget }: { plan: PlanSummary | null; budget: number | null; onBudget: (buckets: number) => void }) {
  if (!plan)
    return (
      <div className="card cost" data-testid="estimate">
        <div className="muted">The cost shows once the plan has no problems.</div>
      </div>
    );
  const limit = budget ?? plan.budget;
  const runs = Object.values(plan.nodes).reduce((a, x) => a + x.runs, 0);
  return (
    <div className="card cost" data-testid="estimate">
      <div className="muted">This plan will likely cost</div>
      <div className="cost-big" data-testid="cost">
        {tokenRange(plan.estimate)} tokens
      </div>
      <div className="bar">
        <div className="bar-fill blue" style={{ width: `${Math.min(100, (plan.estimate.high / Math.max(limit, 0.0001)) * 100)}%` }} />
      </div>
      <div>
        {runs === plan.worstCaseRuns ? `${runs}` : `${runs} to ${plan.worstCaseRuns}`} farmer turn{plan.worstCaseRuns === 1 ? "" : "s"} · stop at{" "}
        <input
          className="inline-num"
          type="number"
          min={1}
          step={10}
          value={Math.round(bucketsToTokens(limit) / 1000)}
          onChange={(e) => Number(e.target.value) > 0 && onBudget(tokensToBuckets(Number(e.target.value) * 1000))}
          aria-label="Spending limit in thousands of tokens"
          data-testid="budget"
        />
        k tokens
      </div>
      <div className="muted" data-testid="solo-line">
        One farmer alone: about {formatTokens(plan.solo.high)} tokens
      </div>
    </div>
  );
}

export function EstimateDialog({ name, plan, initial, onStart, onClose }: { name: string; plan: PlanSummary; initial: number; onStart: (budget: number) => void; onClose: () => void }) {
  const [k, setK] = useState(String(Math.round(bucketsToTokens(initial) / 1000)));
  const b = tokensToBuckets(Number(k) * 1000);
  return (
    <div className="modal-back" role="dialog" aria-modal="true" aria-label="Before you start" data-testid="estimate-dialog">
      <form
        className="modal"
        onSubmit={(e) => {
          e.preventDefault();
          if (b > 0) onStart(b);
        }}
      >
        <h3>Before {name} starts</h3>
        <dl className="facts">
          <dt>Likely cost</dt>
          <dd>{tokenRange(plan.estimate)} tokens</dd>
          <dt>Farmer turns</dt>
          <dd>up to {plan.worstCaseRuns} (if every check sends work back the full number of times)</dd>
          <dt>One farmer alone</dt>
          <dd>about {formatTokens(plan.solo.high)} tokens</dd>
        </dl>
        <label className="row">
          Spending limit
          <input type="number" min="1" step="10" value={k} onChange={(e) => setK(e.target.value)} aria-label="Spending limit in thousands of tokens" data-testid="dialog-budget" />k tokens
        </label>
        <p className="muted small">The crew stops before any turn that would go over the limit, and asks you what to do.</p>
        <div className="row">
          <button type="submit" className="primary" disabled={!(b > 0)} data-testid="confirm-start">
            Start
          </button>
          <button type="button" onClick={onClose}>
            Cancel
          </button>
        </div>
      </form>
    </div>
  );
}

export function JobList({ jobs, selected, onSelect }: { jobs: JobSummary[]; selected: string | null; onSelect: (id: string) => void }) {
  if (!jobs.length) return <p className="muted panel-body">No harvests yet. Plan a job and press Start.</p>;
  return (
    <ul className="joblist" data-testid="job-list">
      {jobs.slice(0, 40).map((j) => (
        <li key={j.id}>
          <button className={j.id === selected ? "sel" : ""} onClick={() => onSelect(j.id)} title={j.task}>
            <span className={`chip st-${j.status}`}>{statusText(j as JobDetail)}</span> {j.task.slice(0, 60)}
            <div className="muted small">
              {j.blueprintName ?? "One farmer"} · {time(j.createdAt)} · {formatTokens(j.usage.buckets)} tokens
            </div>
          </button>
        </li>
      ))}
    </ul>
  );
}
