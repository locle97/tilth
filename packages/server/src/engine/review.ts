/**
 * The review contract (design §9.2): an Inspector ends with one JSON object,
 * {"score", "verdict", "blocking", "issues"}. This finds the last such object
 * in the text and checks its shape; anything else is "no review" (null), which
 * triggers the one repair call and then `verdict: "unknown"` (§8.6).
 */
import type { ReviewMeta } from "@tilth/shared";

export function parseReview(text: string): ReviewMeta | null {
  const end = text.lastIndexOf("}");
  if (end < 0) return null;
  // Try each "{" from the end backwards until a slice parses as a review.
  for (let start = text.lastIndexOf("{", end); start >= 0; start = text.lastIndexOf("{", start - 1)) {
    let obj: unknown;
    try {
      obj = JSON.parse(text.slice(start, end + 1));
    } catch {
      continue;
    }
    const r = check(obj);
    if (r) return r;
  }
  return null;
}

function check(obj: unknown): ReviewMeta | null {
  if (!obj || typeof obj !== "object" || Array.isArray(obj)) return null;
  const o = obj as Record<string, unknown>;
  const score = typeof o.score === "number" && o.score >= 1 && o.score <= 5 ? Math.round(o.score) : null;
  if (score === null) return null;
  const verdict = o.verdict === "pass" || o.verdict === "revise" ? o.verdict : null;
  if (!verdict) return null;
  const issues = Array.isArray(o.issues)
    ? o.issues
        .filter((i): i is Record<string, unknown> => !!i && typeof i === "object")
        .slice(0, 20)
        .map((i) => ({
          severity: typeof i.severity === "string" ? i.severity : undefined,
          where: typeof i.where === "string" ? i.where.slice(0, 200) : undefined,
          problem: typeof i.problem === "string" ? i.problem.slice(0, 500) : undefined,
          fix: typeof i.fix === "string" ? i.fix.slice(0, 500) : undefined,
        }))
    : [];
  const counted = issues.filter((i) => i.severity === "blocking").length;
  const blocking = typeof o.blocking === "number" && o.blocking >= 0 ? Math.max(Math.floor(o.blocking), counted) : counted;
  return { score, verdict, blocking, issues };
}
