import { useState } from "react";
import Markdown from "react-markdown";
import { formatBuckets, isReviewable, totalInputTokens, type JobDetail, type JobSummary, type PlanSummary, type Range, type UsageTotals } from "@tilth/shared";

const n = (x: number) => x.toLocaleString();
const time = (iso: string | null) => (iso ? new Date(iso).toLocaleString([], { dateStyle: "short", timeStyle: "short" }) : "");
export const range = (r: Range) => `${formatBuckets(r.low)}–${formatBuckets(r.high)}`;
const stripFrontMatter = (s: string) => s.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n\r?\n?/, "");

export function UsageLine({ usage }: { usage: UsageTotals }) {
  return (
    <span title={`${n(usage.inputTokens)} fresh input + ${n(usage.cacheReadTokens)} cache read + ${n(usage.cacheWriteTokens)} cache write; ${n(usage.outputTokens)} output`}>
      {formatBuckets(usage.buckets)} buckets · {n(totalInputTokens(usage))} in ({n(usage.cacheReadTokens)} cache read, {n(usage.cacheWriteTokens)} cache write) · {n(usage.outputTokens)} out
    </span>
  );
}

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
  return (
    <div className="panel-body">
      {running && (
        <div className="live">
          <div className="muted">Working… {liveText ? "live output:" : ""}</div>
          {liveText && <pre className="live-text">{liveText}</pre>}
          <button onClick={onCancel} disabled={busy}>
            Cancel job
          </button>
        </div>
      )}
      {job.status === "paused" && job.pauseReason === "budget_cap" && (
        <form
          className="notice warn"
          data-testid="budget-cap"
          onSubmit={(e) => {
            e.preventDefault();
            const b = Number(raise);
            if (b > 0) onRaise(b);
          }}
        >
          <div>
            {job.error ?? `The next run would go over the budget cap (${formatBuckets(job.usage.buckets)} of ${formatBuckets(job.budget)} buckets used).`}
          </div>
          <div className="row">
            <input
              type="number"
              min={job.budget}
              step="1"
              value={raise}
              onChange={(e) => setRaise(e.target.value)}
              placeholder={String(Math.ceil(job.budget * 1.5))}
              aria-label="New budget cap"
              data-testid="raise-input"
            />
            <button type="submit" disabled={busy || !(Number(raise) > job.budget)} data-testid="raise">
              Raise cap and go on
            </button>
          </div>
          <div className="row">
            <button type="button" onClick={onFinish} disabled={busy} data-testid="finish-early">
              Finish with what exists
            </button>
            <button type="button" onClick={onCancel} disabled={busy}>
              Cancel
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
              Cancel
            </button>
          </div>
        </div>
      )}
      {job.partial && (job.partial.missing.length > 0 || job.partial.flags.length > 0) && (
        <div className="notice warn" data-testid="partial">
          <strong>Partial result.</strong>
          {job.partial.missing.length > 0 && (
            <ul>
              {job.partial.missing.map((m) => (
                <li key={m.node}>
                  Missing {m.label}: {m.reason}
                </li>
              ))}
            </ul>
          )}
          {job.partial.flags.length > 0 && <div>Flags: {job.partial.flags.map((f) => f.replace(/_/g, " ")).join(", ")}</div>}
        </div>
      )}
      {job.status === "failed" && <div className="notice bad">{job.error}</div>}
      {job.deliverable && (
        <>
          <div className="muted small">
            {job.deliverable.path} · {job.deliverable.words} words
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
          <input value={note} onChange={(e) => setNote(e.target.value)} placeholder="revise: what should change?" aria-label="Revision note" data-testid="revise-note" />
          <button type="submit" disabled={busy || !note.trim()}>
            Revise
          </button>
        </form>
      )}
    </div>
  );
}

export function BoardPanel({ job, activity }: { job: JobDetail; activity: string[] }) {
  return (
    <div className="panel-body">
      <dl className="facts">
        <dt>Task</dt>
        <dd>{job.task}</dd>
        <dt>Blueprint</dt>
        <dd>{job.blueprintName ?? "Solo"}</dd>
        <dt>Farmhands</dt>
        <dd>{[...new Set([job.agent, ...job.nodeRuns.map((r) => r.agent).filter((a): a is string => !!a)])].join(", ")}</dd>
        <dt>Status</dt>
        <dd>
          {job.status}
          {job.pauseReason ? ` (${job.pauseReason})` : ""}
        </dd>
        <dt>Water</dt>
        <dd data-testid="job-usage">
          <UsageLine usage={job.usage} />
        </dd>
        <dt>Budget</dt>
        <dd data-testid="job-budget">
          {formatBuckets(job.usage.buckets)} of {formatBuckets(job.budget)} buckets
          {job.estimate ? ` · estimate ${range(job.estimate)}` : ""}
        </dd>
        <dt>Folder</dt>
        <dd>{job.folder}/</dd>
      </dl>
      <h4>What the farm knew</h4>
      {job.loadedNotes.length ? (
        <ul className="notes" data-testid="loaded-notes">
          {job.loadedNotes.map((note) => (
            <li key={note.path}>
              {note.title} <span className="muted small">{note.path} · {note.via} · ~{n(note.tokens)} tokens{note.truncated ? " · cut" : ""}</span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="muted">{job.nodeRuns.some((r) => r.nodeId === "seed" && r.status === "succeeded") ? "No notes in the Brain matched this task." : "Not loaded yet."}</p>
      )}
      <h4>Runs</h4>
      <table className="runs">
        <thead>
          <tr>
            <th>Node</th>
            <th>Hand</th>
            <th>Wave</th>
            <th>Pass</th>
            <th>Rev</th>
            <th>Try</th>
            <th>Status</th>
            <th>Tokens</th>
            <th>Buckets</th>
          </tr>
        </thead>
        <tbody>
          {job.nodeRuns.map((r) => (
            <tr key={r.id} title={r.error ?? ""}>
              <td>{r.nodeId}</td>
              <td>{r.agent ?? ""}</td>
              <td>{r.waveStep ?? ""}</td>
              <td>{r.iteration + 1}</td>
              <td>{r.revision}</td>
              <td>{r.attempt}</td>
              <td className={`st-${r.status}`}>
                {r.status}
                {runNote(r.meta)}
                {r.toolCalls.length ? ` · ${r.toolCalls.map((t) => t.name).join(", ")}` : ""}
              </td>
              <td>{r.agent ? `${n(totalInputTokens(r.usage))} / ${n(r.usage.outputTokens)}` : ""}</td>
              <td>{r.agent ? formatBuckets(r.usage.buckets) : ""}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {job.messages.length > 0 && (
        <>
          <h4>Messages</h4>
          <ul className="activity" data-testid="messages">
            {job.messages.map((m) => (
              <li key={m.id}>
                <strong>
                  {m.from} → {m.to}
                </strong>
                {m.route === "barn" ? " (undelivered, read by the Barn)" : m.deliveredWave === null ? " (not delivered)" : ""}: {m.body}
              </li>
            ))}
          </ul>
        </>
      )}
      {job.revisionNotes.length > 0 && (
        <>
          <h4>Revisions asked for</h4>
          <ol>
            {job.revisionNotes.map((r) => (
              <li key={r.n}>{r.note}</li>
            ))}
          </ol>
        </>
      )}
      {activity.length > 0 && (
        <>
          <h4>Activity</h4>
          <ul className="activity">
            {activity.slice(-12).map((a, i) => (
              <li key={i}>{a}</li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}

/** Short note for the runs table: review score, gauge outcome, skip reason. */
function runNote(meta: Record<string, unknown>): string {
  const bits: string[] = [];
  if (typeof meta.score === "number") bits.push(`score ${meta.score}`);
  if (typeof meta.verdict === "string" && meta.verdict !== "pass") bits.push(meta.verdict);
  if (typeof meta.outcome === "string") bits.push(meta.outcome);
  if (typeof meta.reason === "string") bits.push(meta.reason);
  return bits.length ? ` · ${bits.join(", ")}` : "";
}

/** The estimate before Start (design §8.7). */
export function EstimateLine({ plan, budget, onEdit }: { plan: PlanSummary; budget: number | null; onEdit: () => void }) {
  return (
    <span data-testid="estimate">
      Estimate {range(plan.estimate)} buckets · up to {plan.worstCaseRuns} run{plan.worstCaseRuns === 1 ? "" : "s"} · Solo would be {range(plan.solo)} · cap{" "}
      <button type="button" className="link" onClick={onEdit} title="Change the budget cap" data-testid="edit-cap">
        {formatBuckets(budget ?? plan.budget)}
      </button>
    </span>
  );
}

export function EstimateDialog({
  name,
  plan,
  initial,
  label,
  onStart,
  onClose,
}: {
  name: string;
  plan: PlanSummary;
  initial: number;
  label: string;
  onStart: (budget: number) => void;
  onClose: () => void;
}) {
  const [budget, setBudget] = useState(String(initial));
  const b = Number(budget);
  return (
    <div className="modal-back" role="dialog" aria-modal="true" aria-label="Estimate" data-testid="estimate-dialog">
      <form
        className="modal"
        onSubmit={(e) => {
          e.preventDefault();
          if (b > 0) onStart(b);
        }}
      >
        <h3>Before {name} starts</h3>
        <dl className="facts">
          <dt>Estimate</dt>
          <dd>{range(plan.estimate)} buckets</dd>
          <dt>Runs</dt>
          <dd>up to {plan.worstCaseRuns} (if every loop goes the full way)</dd>
          <dt>Solo</dt>
          <dd>{range(plan.solo)} buckets for one farmhand alone</dd>
        </dl>
        <label className="row">
          Budget cap
          <input type="number" min="1" step="1" value={budget} onChange={(e) => setBudget(e.target.value)} aria-label="Budget cap" data-testid="budget" />
          buckets
        </label>
        <p className="muted small">The farm pauses before any run that would go over the cap, and asks you what to do.</p>
        <div className="row">
          <button type="submit" className="primary" disabled={!(b > 0)} data-testid="confirm-start">
            {label}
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
  if (!jobs.length) return null;
  return (
    <div className="joblist">
      <h4>Jobs</h4>
      <ul>
        {jobs.slice(0, 12).map((j) => (
          <li key={j.id}>
            <button className={j.id === selected ? "sel" : ""} onClick={() => onSelect(j.id)} title={j.task}>
              <span className={`chip st-${j.status}`}>{j.status.replace("_", " ")}</span> {j.task.slice(0, 48)}
              {j.blueprintName && j.blueprintName !== "Solo" ? <span className="muted small"> · {j.blueprintName}</span> : null}
              <span className="muted small"> · {time(j.createdAt)}</span>
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}
