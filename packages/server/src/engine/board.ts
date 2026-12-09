/**
 * `_board.md`: the permanent, tool-independent record of a job (design §8.3):
 * pieces, owners, statuses, scores, messages and costs, with wikilinks to each
 * artifact. Regenerated whenever the job reaches a resting state.
 */
import { formatBuckets, totalInputTokens, type JobDetail } from "@tilth/shared";

const link = (path: string, label?: string) => `[[${path.replace(/\.md$/, "")}${label ? `|${label}` : ""}]]`;
const n = (x: number) => x.toLocaleString("en-US");
const cell = (s: string) => s.replace(/[|\n]/g, " ");
/** ISO timestamp → local "2026-12-09 17:08", the owner's clock. */
export function localStamp(iso: string | null): string {
  if (!iso) return "";
  const d = new Date(iso);
  const p = (x: number) => String(x).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

function runNote(meta: Record<string, unknown>): string {
  const review = meta.review as { score?: number | null; verdict?: string } | undefined;
  if (review) return review.score ? `score ${review.score}, ${review.verdict}` : `review ${review.verdict ?? "unknown"}`;
  if (typeof meta.outcome === "string") {
    const flags = (meta.flags as string[] | undefined) ?? [];
    return `${meta.outcome}${flags.length ? ` (${flags.join(", ")})` : ""}`;
  }
  if (meta.passThrough) return "pass-through";
  return "";
}

export function renderBoard(job: JobDetail): string {
  const out: string[] = [];
  out.push(`# Notice Board: ${job.task.split(/\r?\n/)[0]!.slice(0, 80)}`);
  out.push("");
  out.push(`- **Status:** ${job.status}${job.pauseReason ? ` (${job.pauseReason})` : ""}`);
  out.push(`- **Blueprint:** ${job.blueprintName ?? "Solo"}${job.plan ? ` (${job.plan.waves.length - 1} waves, at most ${job.plan.worstCaseRuns} agent runs)` : ""}`);
  out.push(`- **Started:** ${localStamp(job.createdAt)}${job.finishedAt ? ` · **Finished:** ${localStamp(job.finishedAt)}` : ""}`);
  if (job.deliverable) out.push(`- **Deliverable:** ${link(job.deliverable.path, "current version")} (${job.deliverable.words} words)`);
  if (job.acceptedPath) out.push(`- **Accepted and filed:** ${link(job.acceptedPath)}`);
  if (job.error) out.push(`- **Problem:** ${job.error.replace(/\s+/g, " ").slice(0, 400)}`);
  out.push(
    `- **Water used:** ${formatBuckets(job.usage.buckets)} of ${formatBuckets(job.budget)} buckets${job.estimate ? ` (estimate ${formatBuckets(job.estimate.low)}–${formatBuckets(job.estimate.high)})` : ""}; ${n(totalInputTokens(job.usage))} input tokens, of which ${n(job.usage.cacheReadTokens)} cache read and ${n(job.usage.cacheWriteTokens)} cache write; ${n(job.usage.outputTokens)} output`,
  );
  if (job.partial) {
    out.push("");
    out.push("## Partial result");
    out.push("");
    for (const m of job.partial.missing) out.push(`- Missing: **${m.label}**: ${m.reason}`);
    for (const f of job.partial.flags) out.push(`- Flag: ${f === "quality_gate_not_met" ? "the quality gate was not met; the checkers were still not satisfied when the loop ran out" : f}`);
  }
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
  out.push("| Node | Pass | Revision | Attempt | Farmhand | Status | Note | Input (cache read / write) | Output | Buckets | Tools |");
  out.push("| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |");
  for (const r of job.nodeRuns) {
    const tools = r.toolCalls.length ? r.toolCalls.map((t) => `${t.name}${t.outcome === "ok" ? "" : ` (${t.outcome})`}`).join(", ") : "";
    const input = r.agent ? `${n(totalInputTokens(r.usage))} (${n(r.usage.cacheReadTokens)} / ${n(r.usage.cacheWriteTokens)})` : "";
    const status = r.error ? `${r.status}: ${cell(r.error).slice(0, 80)}` : r.status;
    out.push(
      `| ${r.nodeId} | ${r.iteration + 1} | ${r.revision} | ${r.attempt} | ${r.agent ?? ""} | ${status} | ${cell(runNote(r.meta))} | ${input} | ${r.agent ? n(r.usage.outputTokens) : ""} | ${r.agent ? formatBuckets(r.usage.buckets) : ""} | ${tools} |`,
    );
  }
  if (job.messages.length) {
    out.push("");
    out.push("## Messages");
    out.push("");
    for (const m of job.messages) {
      const where = m.route === "barn" ? "read at the Barn (no later turn)" : m.route === "all" ? "to everyone after" : m.deliveredToRun ? "delivered" : "not delivered";
      out.push(`- **${m.from} → ${m.to}** (wave ${m.writtenWave}, ${where}): ${m.body.replace(/\s+/g, " ")}`);
    }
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
  for (const a of job.artifacts) {
    const extra = [a.kind, a.iteration ? `pass ${a.iteration + 1}` : "", a.revision ? `revision ${a.revision}` : "", a.words ? `${a.words} words` : ""].filter(Boolean).join(", ");
    out.push(`- ${link(a.path)}: ${extra}`);
  }
  out.push("");
  return out.join("\n");
}
