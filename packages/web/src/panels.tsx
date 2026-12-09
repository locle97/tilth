import { useState } from "react";
import Markdown from "react-markdown";
import { formatBuckets, totalInputTokens, type JobDetail, type JobSummary, type UsageTotals } from "@tilth/shared";

const n = (x: number) => x.toLocaleString();
const time = (iso: string | null) => (iso ? new Date(iso).toLocaleString([], { dateStyle: "short", timeStyle: "short" }) : "");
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
  busy,
}: {
  job: JobDetail;
  liveText: string;
  onAccept: () => void;
  onRevise: (note: string) => void;
  onCancel: () => void;
  onResume: () => void;
  busy: boolean;
}) {
  const [note, setNote] = useState("");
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
      {job.status === "paused" && (
        <div className="notice warn">
          {job.error}
          <div>
            <button onClick={onResume} disabled={busy}>
              Resume
            </button>{" "}
            <button onClick={onCancel} disabled={busy}>
              Cancel
            </button>
          </div>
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
      {job.status === "delivered" && (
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
        <dt>Farmhand</dt>
        <dd>{job.agent}</dd>
        <dt>Status</dt>
        <dd>
          {job.status}
          {job.pauseReason ? ` (${job.pauseReason})` : ""}
        </dd>
        <dt>Water</dt>
        <dd data-testid="job-usage">
          <UsageLine usage={job.usage} />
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
              <td>{r.iteration}</td>
              <td>{r.attempt}</td>
              <td className={`st-${r.status}`}>
                {r.status}
                {r.toolCalls.length ? ` · ${r.toolCalls.map((t) => t.name).join(", ")}` : ""}
              </td>
              <td>{r.agent ? `${n(totalInputTokens(r.usage))} / ${n(r.usage.outputTokens)}` : ""}</td>
              <td>{r.agent ? formatBuckets(r.usage.buckets) : ""}</td>
            </tr>
          ))}
        </tbody>
      </table>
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

export function JobList({ jobs, selected, onSelect }: { jobs: JobSummary[]; selected: string | null; onSelect: (id: string) => void }) {
  if (!jobs.length) return null;
  return (
    <div className="joblist">
      <h4>Jobs</h4>
      <ul>
        {jobs.slice(0, 12).map((j) => (
          <li key={j.id}>
            <button className={j.id === selected ? "sel" : ""} onClick={() => onSelect(j.id)} title={j.task}>
              <span className={`chip st-${j.status}`}>{j.status}</span> {j.task.slice(0, 48)}
              <span className="muted small"> · {time(j.createdAt)}</span>
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}
