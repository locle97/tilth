/**
 * Practice run (§5.2): the plan on the mock runner, for free. Shows the order
 * of turns, where notes land and how checks would go, with you choosing
 * whether each check passes.
 */
import { useState } from "react";
import { planToLayout, type CrewPlan, type DryRunResult, type Layout, type WorkStep } from "@tilth/shared";
import { api } from "../api.ts";
import { partName, type Names } from "../watch/field-state.ts";

export function PracticeRun({ plan, names, onClose }: { plan: CrewPlan; names: Names; onClose: () => void }) {
  const checks = plan.steps.map((s, i) => ({ s, i })).filter((x): x is { s: WorkStep; i: number } => x.s.kind === "work" && !!x.s.check);
  const [gauges, setGauges] = useState<Record<string, number>>(() => Object.fromEntries(checks.map((c) => [c.s.check!.id, 1])));
  const [result, setResult] = useState<DryRunResult | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const layout = (() => {
    try {
      return planToLayout(plan);
    } catch {
      return null;
    }
  })();
  const run = async () => {
    setBusy(true);
    setError(null);
    try {
      setResult(await api.practice(plan, gauges));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="modal-back" role="dialog" aria-modal="true" aria-label="Practice run" data-testid="practice">
      <div className="modal wide">
        <h3>Practice run (free)</h3>
        <p className="muted small">The crew walks through the plan on canned work. Nothing is sent to a model and no tokens are used.</p>
        {checks.map(({ s, i }) => (
          <label className="row" key={s.check!.id}>
            Step {i + 1}'s check is happy
            <select value={gauges[s.check!.id] ?? 1} onChange={(e) => setGauges((g) => ({ ...g, [s.check!.id]: Number(e.target.value) }))} data-testid={`practice-check-${i}`}>
              {Array.from({ length: s.check!.send_back_max + 1 }, (_, k) => (
                <option key={k} value={k + 1}>
                  on try {k + 1}
                </option>
              ))}
              <option value={0}>never</option>
            </select>
          </label>
        ))}
        <div className="row">
          <button className="primary" onClick={run} disabled={busy} data-testid="practice-go" autoFocus>
            {result ? "Run it again" : "Run the practice"}
          </button>
          <button onClick={onClose} data-testid="practice-close">
            Close
          </button>
        </div>
        {error && <div className="notice bad">{error}</div>}
        {result && (
          <div data-testid="practice-result">
            {!result.ok && (result.problems ?? []).filter((p) => p.level === "error").map((p) => <div className="problem error" key={p.message}>{p.message}</div>)}
            {result.ok && (
              <>
                <h4>Order of turns</h4>
                <ol className="practice-steps">
                  {result.steps
                    .filter((s) => s.agent || s.type === "rain_gauge" || s.note)
                    .map((s, k) => (
                      <li key={k} className={`st-${s.status}`}>
                        {s.agent ? <strong>{names(s.agent).name}</strong> : <strong>{s.type === "rain_gauge" ? "Good enough?" : "The lead"}</strong>}
                        {turnText(layout, s.node, s.type ?? "", names)}
                        {s.iteration > 0 ? ` (try ${s.iteration + 1})` : ""}
                        {s.note ? ` · ${s.note}` : ""}
                      </li>
                    ))}
                </ol>
                {result.messages.length > 0 && (
                  <>
                    <h4>Where notes land</h4>
                    <ul>
                      {result.messages.map((m, k) => (
                        <li key={k}>
                          {names(m.from).name} → {names(m.to).name}: {m.deliveredTo ? readWhere(layout, m.deliveredTo, names) : "read by the lead at the end"}
                        </li>
                      ))}
                    </ul>
                  </>
                )}
                <p data-testid="practice-outcome">
                  <strong>{result.outcomeNote}</strong> <span className="muted small">Used 0 tokens, took {(result.elapsedMs / 1000).toFixed(1)} s.</span>
                </p>
              </>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

/** What a turn was, without repeating the farmer's name or "Good enough?" in front of it. */
function turnText(layout: Layout | null, node: string, type: string, names: Names): string {
  if (type === "rain_gauge") return "";
  const n = layout?.nodes.find((x) => x.id === node);
  if (n?.type === "inspector_hut") return n.config.angle ? `: checks for ${n.config.angle}` : ": checks the work";
  return `: ${partName(layout, node, names)}`;
}

/** Where a note was read, as a short phrase. */
function readWhere(layout: Layout | null, node: string, names: Names): string {
  const n = layout?.nodes.find((x) => x.id === node) ?? layout?.nodes.find((x) => node.startsWith(`${x.id}.`));
  switch (n?.type) {
    case "plot":
      return n.label ? `read while doing "${n.label}"` : "read while doing the work";
    case "inspector_hut":
      return "read while checking";
    case "long_table":
      return "read while talking it over";
    case "barn":
      return "read by the lead at the end";
    default:
      return `read in ${partName(layout, node, names).toLowerCase()}`;
  }
}
