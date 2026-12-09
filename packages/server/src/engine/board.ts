/**
 * `_board.md`: the permanent, tool-independent record of a job (design §8.3).
 * Regenerated whenever the job reaches a resting state.
 */
import { formatBuckets, totalInputTokens, type JobDetail } from "@tilth/shared";

const link = (path: string, label?: string) => `[[${path.replace(/\.md$/, "")}${label ? `|${label}` : ""}]]`;
const n = (x: number) => x.toLocaleString("en-US");
/** ISO timestamp → local "2026-12-09 17:08", the owner's clock. */
export function localStamp(iso: string | null): string {
  if (!iso) return "";
  const d = new Date(iso);
  const p = (x: number) => String(x).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

export function renderBoard(job: JobDetail): string {
  const out: string[] = [];
  out.push(`# Notice Board: ${job.task.split(/\r?\n/)[0]!.slice(0, 80)}`);
  out.push("");
  out.push(`- **Status:** ${job.status}${job.pauseReason ? ` (${job.pauseReason})` : ""}`);
  out.push(`- **Farmhand:** ${job.agent}`);
  out.push(`- **Started:** ${localStamp(job.createdAt)}${job.finishedAt ? ` · **Finished:** ${localStamp(job.finishedAt)}` : ""}`);
  if (job.deliverable) out.push(`- **Deliverable:** ${link(job.deliverable.path, "current version")} (${job.deliverable.words} words)`);
  if (job.acceptedPath) out.push(`- **Accepted and filed:** ${link(job.acceptedPath)}`);
  if (job.error) out.push(`- **Problem:** ${job.error.replace(/\s+/g, " ").slice(0, 400)}`);
  out.push(
    `- **Water used:** ${formatBuckets(job.usage.buckets)} buckets (${n(totalInputTokens(job.usage))} input tokens, of which ${n(job.usage.cacheReadTokens)} cache read and ${n(job.usage.cacheWriteTokens)} cache write; ${n(job.usage.outputTokens)} output)`,
  );
  out.push("");
  out.push("## Task");
  out.push("");
  out.push(job.task);
  out.push("");
  out.push("## What the farm knew");
  out.push("");
  if (job.loadedNotes.length) {
    for (const note of job.loadedNotes) out.push(`- ${link(note.path, note.title)} (${note.via}, ~${n(note.tokens)} tokens${note.truncated ? ", cut to fit" : ""})`);
  } else {
    out.push("- No notes from the Brain matched this task.");
  }
  out.push("");
  out.push("## Runs");
  out.push("");
  out.push("| Node | Revision | Attempt | Farmhand | Status | Input (cache read / write) | Output | Buckets | Tools |");
  out.push("| --- | --- | --- | --- | --- | --- | --- | --- | --- |");
  for (const r of job.nodeRuns) {
    const tools = r.toolCalls.length ? r.toolCalls.map((t) => `${t.name}${t.outcome === "ok" ? "" : ` (${t.outcome})`}`).join(", ") : "";
    const input = r.agent ? `${n(totalInputTokens(r.usage))} (${n(r.usage.cacheReadTokens)} / ${n(r.usage.cacheWriteTokens)})` : "";
    const status = r.error ? `${r.status}: ${r.error.replace(/[|\n]/g, " ").slice(0, 80)}` : r.status;
    out.push(`| ${r.nodeId} | ${r.iteration} | ${r.attempt} | ${r.agent ?? ""} | ${status} | ${input} | ${r.agent ? n(r.usage.outputTokens) : ""} | ${r.agent ? formatBuckets(r.usage.buckets) : ""} | ${tools} |`);
  }
  if (job.revisionNotes.length) {
    out.push("");
    out.push("## Revisions asked for");
    out.push("");
    for (const r of job.revisionNotes) out.push(`${r.n}. ${r.note.replace(/\s+/g, " ")} (${localStamp(r.createdAt)})`);
  }
  out.push("");
  out.push("## Produce");
  out.push("");
  for (const a of job.artifacts) out.push(`- ${link(a.path)}: ${a.kind}${a.iteration ? `, revision ${a.iteration}` : ""}${a.words ? `, ${a.words} words` : ""}`);
  out.push("");
  return out.join("\n");
}
