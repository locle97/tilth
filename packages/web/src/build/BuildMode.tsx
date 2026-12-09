import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from "react";
import {
  PALETTE,
  compile,
  connectOptions,
  duplicateLayout,
  emptyLayout,
  engineIssues,
  formatBuckets,
  nodeAt,
  nodeById,
  parseLayout,
  summarisePlan,
  type BlueprintView,
  type DryRunResult,
  type FarmhandView,
  type Issue,
  type Layout,
  type NodeType,
  type PlanSummary,
} from "@tilth/shared";
import { api } from "../api.ts";
import { TYPE_LABELS, farmView, type FarmView, type NodeLook } from "../farm-state.ts";
import { FarmScene, type SceneEdit } from "../scene/FarmScene.tsx";
import { PlanView } from "../scene/PlanView.tsx";
import { ConfigPanel, FarmPanel } from "./ConfigPanel.tsx";
import { initialEditor, keyToCmd, reduce, type EditorCmd, type EditorState } from "./editor-state.ts";

/**
 * Build mode (design §5.3, M3): lay out your own farm. The palette on the
 * left, the farm in the middle (isometric or plan view), the side panel on
 * the right. Everything works with the mouse and with the keyboard alone.
 */

const DRAFT_KEY = "tilth.build.draft";

export interface BuildStatus {
  layout: Layout;
  /** True when Start may be pressed: no errors in the browser's check (§5.3). */
  startable: boolean;
  firstError: string | null;
  plan: PlanSummary | null;
}

function loadDraft(): Layout {
  try {
    const raw = localStorage.getItem(DRAFT_KEY);
    if (raw) {
      const p = parseLayout(JSON.parse(raw));
      if (p.ok) return p.layout;
    }
  } catch {
    /* no storage */
  }
  return emptyLayout();
}

const slug = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_|_$/g, "")
    .slice(0, 40) || "farm";

/** The next thing a first-time builder should do, in one line (TIL-88). */
export function nextHint(l: Layout, issues: Issue[]): string {
  const types = l.nodes.map((n) => n.type);
  if (!types.includes("seed_shed")) return "Every farm starts at a Seed Shed: press 1, then Enter.";
  if (l.nodes.length === 1) return "Press 2 to pick a Plot, move the yellow cursor with the arrow keys, and press Enter to place it. Or drag a building from the palette.";
  if (!types.includes("barn")) return "Every farm ends at a Barn, which files the deliverable: press 3, then Enter.";
  const errors = issues.filter((i) => i.level === "error");
  if (errors.some((i) => /not connected|leads nowhere|needs \d.* path/.test(i.message)))
    return "Connect the buildings: put the cursor on one, press C, move to the next and press Enter. With the mouse, drag from the round port on a building's right to the next one.";
  if (errors.length) return `Fix the ⚠ problems: press N to jump to the next one, E to change its settings. (${errors.length} left)`;
  return "Ready. Press D to walk the fields for free, then type a task above and press Start. Ctrl+S saves it as a Blueprint.";
}

const KEYS: [string, string][] = [
  ["Arrow keys", "move the cursor"],
  ["1–6", "pick a building from the palette"],
  ["Enter", "place it at the cursor; on a building, open its settings"],
  ["C, then Enter", "connect the building under the cursor to the next one"],
  ["1–4", "pick how two buildings connect, when there is a choice"],
  ["E", "set up the building under the cursor (Esc comes back)"],
  ["Shift + arrows", "move the building under the cursor"],
  ["Delete", "remove the building under the cursor"],
  ["N", "jump to the next problem"],
  ["T", "tidy the layout"],
  ["V", "switch between the farm and plan view"],
  ["D", "walk the fields: a free dry run"],
  ["Ctrl+Z / Ctrl+Shift+Z", "undo / redo (100 steps)"],
  ["Ctrl+S", "save as a Blueprint"],
  ["Esc", "cancel; ? shows this list"],
];

function DryRunPanel({
  layout,
  result,
  stale,
  busy,
  gauges,
  step,
  onGauges,
  onRun,
  onStep,
}: {
  layout: Layout;
  result: DryRunResult | null;
  stale: boolean;
  busy: boolean;
  gauges: Record<string, number>;
  step: number | null;
  onGauges: (g: Record<string, number>) => void;
  onRun: () => void;
  onStep: (s: number | null) => void;
}) {
  const gaugeNodes = layout.nodes.filter((n) => n.type === "rain_gauge");
  const steps = result ? [...new Set(result.steps.map((s) => s.step))] : [];
  const name = (id: string) => layout.nodes.find((n) => n.id === id)?.label ?? id;
  return (
    <div className="panel-body" data-testid="dry-run-panel">
      <h3>Walk the fields</h3>
      <p className="muted small">The farm runs on the mock runner: real wave order, loops and notes, canned pieces, no tokens.</p>
      {gaugeNodes.map((g) => {
        const max = g.type === "rain_gauge" ? g.config.max_iterations : 2;
        return (
          <label key={g.id} className="field">
            <span className="field-label">{name(g.id)} is satisfied</span>
            <select value={gauges[g.id] ?? 1} onChange={(e) => onGauges({ ...gauges, [g.id]: Number(e.target.value) })} data-testid={`dry-gauge-${g.id}`}>
              {Array.from({ length: Math.max(1, Math.min(3, max)) + 1 }, (_, i) => i + 1).map((p) => (
                <option key={p} value={p}>
                  on pass {p}
                </option>
              ))}
              <option value={0}>never (passes run out)</option>
            </select>
          </label>
        );
      })}
      <button className="primary" onClick={onRun} disabled={busy} data-testid="dry-run">
        {busy ? "Walking…" : result ? "Walk again (D)" : "Walk the fields (D)"}
      </button>
      {result && (
        <div className={stale ? "stale" : ""}>
          {stale && <p className="warn small">The farm changed since this walk. Walk again to update it.</p>}
          {!result.ok ? (
            <div className="notice bad">The farm cannot run yet: {result.issues.find((i) => i.level === "error")?.message}</div>
          ) : (
            <>
              <p data-testid="dry-summary">
                <strong>{result.outcomeNote}</strong>
                <br />
                <span className="muted small">
                  {result.steps.filter((s) => s.agent).length} agent runs in {steps.length} waves · {result.tokens} tokens spent · {result.elapsedMs} ms
                  {result.plan ? ` · a real run would cost about ${formatBuckets(result.plan.estimate.low)}–${formatBuckets(result.plan.estimate.high)} buckets` : ""}
                </span>
              </p>
              <div className="row">
                <button onClick={() => onStep(step === null ? steps[0]! : Math.max(steps[0]!, step - 1))} disabled={step !== null && step <= steps[0]!}>
                  ◀
                </button>
                <span className="small">{step === null ? "Show it on the farm, wave by wave" : `Wave step ${steps.indexOf(step) + 1} of ${steps.length}`}</span>
                <button onClick={() => onStep(step === null ? steps[0]! : Math.min(steps[steps.length - 1]!, step + 1))} disabled={step !== null && step >= steps[steps.length - 1]!} data-testid="dry-next">
                  ▶
                </button>
                {step !== null && (
                  <button className="link" onClick={() => onStep(null)}>
                    done
                  </button>
                )}
              </div>
              <ol className="dry-steps">
                {steps.map((st) => (
                  <li key={st} className={step === st ? "sel" : ""}>
                    {result.steps
                      .filter((s) => s.step === st)
                      .map((s, i) => (
                        <span key={i} className={`chip st-${s.status}`}>
                          {s.label}
                          {s.agent ? ` (${s.agent})` : ""}
                          {s.iteration > 0 ? `, pass ${s.iteration + 1}` : ""}
                          {s.note ? `: ${s.note}` : ""}
                        </span>
                      ))}
                  </li>
                ))}
              </ol>
              {result.messages.length > 0 && (
                <>
                  <h4>Where notes would land</h4>
                  <ul className="notes small">
                    {result.messages.map((m, i) => (
                      <li key={i}>
                        {m.from} → @{m.to}: read by {m.deliveredTo ? name(m.deliveredTo.split(".")[0]!) : "nobody"}
                        {m.route === "barn" ? " (no later run, so the Barn reads it)" : ""}
                      </li>
                    ))}
                  </ul>
                </>
              )}
            </>
          )}
        </div>
      )}
    </div>
  );
}

function LibraryPanel({ blueprints, current, onOpen, onRemove }: { blueprints: BlueprintView[]; current: string; onOpen: (b: BlueprintView, copy: boolean) => void; onRemove: (b: BlueprintView) => void }) {
  const [confirm, setConfirm] = useState<string | null>(null);
  const groups: [string, BlueprintView[]][] = [
    ["Your Blueprints", blueprints.filter((b) => b.source === "saved")],
    ["Starter Blueprints", blueprints.filter((b) => b.source === "starter")],
  ];
  return (
    <div className="panel-body" data-testid="library-panel">
      <h3>Blueprints</h3>
      <p className="muted small">Opening one replaces the farm on the grid; Ctrl+Z brings yours back.</p>
      {groups.map(([title, list]) => (
        <div key={title}>
          <h4>{title}</h4>
          {!list.length && <p className="muted small">None yet. Build a farm and press Save (Ctrl+S).</p>}
          <ul className="library">
            {list.map((b) => (
              <li key={b.id} className={b.id === current ? "sel" : ""} data-testid={`bp-${b.id}`}>
                <div>
                  <strong>{b.name}</strong>
                  {b.issues.some((i) => i.level === "error") && <span className="chip bad-chip">has problems</span>}
                  <div className="muted small">{b.description || `${b.layout.nodes.length} buildings`}</div>
                  {b.plan && (
                    <div className="muted small">
                      {b.plan.waves.length} waves · up to {b.plan.worstCaseRuns} runs · {formatBuckets(b.plan.estimate.low)}–{formatBuckets(b.plan.estimate.high)} buckets
                    </div>
                  )}
                </div>
                <div className="row">
                  {b.source === "saved" && (
                    <button onClick={() => onOpen(b, false)} data-testid={`bp-edit-${b.id}`}>
                      Edit
                    </button>
                  )}
                  <button onClick={() => onOpen(b, true)} data-testid={`bp-dup-${b.id}`}>
                    {b.source === "starter" ? "Duplicate and edit" : "Duplicate"}
                  </button>
                  {b.source === "saved" &&
                    (confirm === b.id ? (
                      <button
                        onClick={() => {
                          setConfirm(null);
                          onRemove(b);
                        }}
                      >
                        Yes, remove
                      </button>
                    ) : (
                      <button className="link" onClick={() => setConfirm(b.id)}>
                        remove
                      </button>
                    ))}
                </div>
              </li>
            ))}
          </ul>
        </div>
      ))}
    </div>
  );
}

function SavePanel({ layout, blueprints, onSave, busy }: { layout: Layout; blueprints: BlueprintView[]; onSave: (l: Layout) => void; busy: boolean }) {
  const [name, setName] = useState(layout.name);
  const [description, setDescription] = useState(layout.description ?? "");
  const existing = blueprints.find((b) => b.id === layout.id && b.source === "saved");
  const taken = blueprints.map((b) => b.id);
  const freshId = () => {
    let id = `bp_${slug(name)}`;
    for (let i = 2; taken.includes(id); i++) id = `bp_${slug(name)}_${i}`;
    return id;
  };
  const save = (asNew: boolean) => onSave({ ...layout, id: !asNew && existing ? existing.id : freshId(), name: name.trim(), ...(description.trim() ? { description: description.trim() } : { description: undefined }) });
  return (
    <form
      className="panel-body"
      data-testid="save-panel"
      onSubmit={(e) => {
        e.preventDefault();
        if (name.trim()) save(false);
      }}
    >
      <h3>Save as Blueprint</h3>
      <p className="muted small">Saved to Blueprints/ in your Brain folder as plain JSON. You can save a farm that still has problems and finish it later.</p>
      <label className="field">
        <span className="field-label">Name</span>
        <input value={name} onChange={(e) => setName(e.target.value)} maxLength={80} data-testid="save-name" autoFocus />
      </label>
      <label className="field">
        <span className="field-label">Description</span>
        <textarea rows={3} value={description} onChange={(e) => setDescription(e.target.value)} maxLength={400} />
      </label>
      <div className="row">
        <button className="primary" type="submit" disabled={busy || !name.trim()} data-testid="save-submit">
          {existing ? `Save changes to "${existing.name}"` : "Save"}
        </button>
        {existing && (
          <button type="button" onClick={() => save(true)} disabled={busy || !name.trim()}>
            Save as a new Blueprint
          </button>
        )}
      </div>
    </form>
  );
}

type Tab = "building" | "dry" | "library" | "save";

export function BuildMode({
  roster,
  blueprints,
  load,
  onStatus,
  onBlueprintsChanged,
}: {
  roster: FarmhandView[];
  blueprints: BlueprintView[];
  /** A Blueprint to open, from the Run mode picker. */
  load: { layout: Layout; token: number } | null;
  onStatus: (s: BuildStatus) => void;
  onBlueprintsChanged: () => void;
}) {
  const [s, dispatch] = useReducer((st: EditorState, cmd: EditorCmd) => reduce(st, cmd, { agents: st.agents ?? [] }), undefined, () => ({ ...initialEditor(loadDraft()), agents: roster.map((h) => h.id) }));
  useEffect(() => {
    dispatch({ kind: "agents", agents: roster.map((h) => h.id) });
  }, [roster]);
  const [tab, setTab] = useState<Tab>("building");
  const [hover, setHover] = useState<[number, number] | null>(null);
  const [dry, setDry] = useState<{ result: DryRunResult; hash: string } | null>(null);
  const [dryBusy, setDryBusy] = useState(false);
  const [gauges, setGauges] = useState<Record<string, number>>({});
  const [step, setStep] = useState<number | null>(null);
  const [serverPlan, setServerPlan] = useState<PlanSummary | null>(null);
  const [saving, setSaving] = useState(false);
  const farmRef = useRef<HTMLDivElement>(null);
  const drag = useRef<{ kind: "node"; id: string; from: [number, number]; moved: boolean } | { kind: "palette"; type: NodeType } | null>(null);
  const layout = s.history.present;

  // Live validation (§5.3): the same compile the server runs, with the same roster.
  const roster4compile = useMemo(() => roster.map((h) => ({ id: h.id, tools: h.tools, preferredTier: h.preferredTier })), [roster]);
  const checked = useMemo(() => {
    const r = compile(layout, roster.length ? { roster: roster4compile } : {});
    const issues = [...r.issues, ...(r.layout ? engineIssues(r.layout) : [])];
    return { issues, plan: r.plan, ok: r.ok && !issues.some((i) => i.level === "error"), hash: r.plan?.layoutHash ?? null };
  }, [layout, roster, roster4compile]);
  const errors = useMemo(() => checked.issues.filter((i) => i.level === "error"), [checked.issues]);
  const clientPlan = useMemo(() => (checked.plan ? summarisePlan(checked.plan) : null), [checked.plan]);
  const plan = serverPlan && serverPlan.layoutHash === checked.hash ? serverPlan : clientPlan;

  // The server's estimate uses observed costs; ask for it once the farm compiles.
  useEffect(() => {
    if (!checked.plan) return;
    let live = true;
    const t = setTimeout(() => {
      api
        .estimateLayout(layout)
        .then((r) => live && setServerPlan(r.plan))
        .catch(() => {});
    }, 300);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [layout, checked.plan]);

  useEffect(() => {
    try {
      localStorage.setItem(DRAFT_KEY, JSON.stringify(layout));
    } catch {
      /* no storage */
    }
  }, [layout]);

  const firstError = errors[0]?.message ?? null;
  useEffect(() => {
    onStatus({ layout, startable: checked.ok, firstError, plan });
  }, [layout, checked.ok, firstError, plan, onStatus]);

  useEffect(() => {
    if (load) dispatch({ kind: "edit", layout: load.layout, flash: { text: `Opened "${load.layout.name}". Ctrl+Z goes back to the farm you had.`, tone: "info" } });
  }, [load]);

  useEffect(() => {
    farmRef.current?.focus();
  }, []);

  const marks = useMemo(() => {
    const m: Record<string, "error" | "warning"> = {};
    for (const i of checked.issues) if (i.node && m[i.node] !== "error") m[i.node] = i.level;
    return m;
  }, [checked.issues]);

  const targets = useMemo(() => {
    const t = new Set<string>();
    if (!s.connectFrom) return t;
    for (const n of layout.nodes) if (n.id !== s.connectFrom && connectOptions(layout, s.connectFrom, n.id).options.length) t.add(n.id);
    return t;
  }, [s.connectFrom, layout]);

  const walk = useCallback(async () => {
    setTab("dry");
    setDryBusy(true);
    try {
      const result = await api.dryRun(layout, gauges);
      setDry({ result, hash: JSON.stringify(layout) });
      setStep(null);
    } catch (e) {
      dispatch({ kind: "edit", layout, flash: { text: (e as Error).message, tone: "bad" } });
    } finally {
      setDryBusy(false);
    }
  }, [layout, gauges]);

  const save = async (l: Layout) => {
    setSaving(true);
    try {
      const v = await api.saveBlueprint(l);
      dispatch({ kind: "edit", layout: { ...layout, id: v.id, name: v.name, ...(l.description ? { description: l.description } : {}) }, flash: { text: `Saved "${v.name}" to Blueprints/${v.id}.json.`, tone: "good" } });
      onBlueprintsChanged();
      setTab("building");
    } catch (e) {
      dispatch({ kind: "edit", layout, flash: { text: (e as Error).message, tone: "bad" } });
    } finally {
      setSaving(false);
    }
  };

  const onKey = (e: React.KeyboardEvent) => {
    const el = e.target as HTMLElement;
    if (el !== farmRef.current) return; // typing in a panel field
    const cmd = keyToCmd(e, s);
    if (!cmd) return;
    e.preventDefault();
    if (cmd === "dryRun") void walk();
    else if (cmd === "save") setTab("save");
    else if (cmd === "nextProblem") dispatch({ kind: "nextProblem", issues: checked.issues });
    else {
      dispatch(cmd);
      if (cmd.kind === "configure" || cmd.kind === "enter") setTab("building");
    }
  };

  // Pointer: palette drag, building drag (move), port drag (connect), click to place.
  const edit: SceneEdit = {
    cursor: s.cursor,
    connectFrom: s.connectFrom,
    targets,
    marks,
    ghost: s.armed && hover ? { type: s.armed, at: hover } : null,
    onTileHover: (at) => setHover(at),
    onTileDown: (at) => {
      farmRef.current?.focus();
      if (s.armed) return;
      if (s.connectFrom) {
        dispatch({ kind: "escape" });
        return;
      }
      dispatch({ kind: "setCursor", at });
      setTab("building");
    },
    onTileUp: (at) => {
      const d = drag.current;
      drag.current = null;
      if (s.armed || d?.kind === "palette") {
        dispatch({ kind: "place", type: d?.kind === "palette" ? d.type : s.armed!, at });
        setTab("building");
        return;
      }
      if (d?.kind === "node" && (d.from[0] !== at[0] || d.from[1] !== at[1])) dispatch({ kind: "move", id: d.id, at });
      if (s.connectFrom) {
        // Released over a building's tile (its label, say): that counts as dropping on the building.
        const n = nodeAt(layout, at);
        if (n && n.id !== s.connectFrom) dispatch({ kind: "connectTo", id: n.id });
        else if (!n) dispatch({ kind: "escape" });
      }
    },
    onNodeDown: (id) => {
      farmRef.current?.focus();
      const n = nodeById(layout, id);
      if (!n) return;
      if (s.connectFrom) {
        dispatch({ kind: "connectTo", id });
        return;
      }
      dispatch({ kind: "setCursor", at: [n.pos[0], n.pos[1]] });
      setTab("building");
      drag.current = { kind: "node", id, from: [n.pos[0], n.pos[1]], moved: false };
    },
    onNodeUp: (id) => {
      const d = drag.current;
      drag.current = null;
      if (s.connectFrom && s.connectFrom !== id) dispatch({ kind: "connectTo", id });
      else if (d?.kind === "palette") {
        const n = nodeById(layout, id);
        if (n) dispatch({ kind: "place", type: d.type, at: [n.pos[0], n.pos[1]] });
      }
    },
    onPortDown: (id) => {
      farmRef.current?.focus();
      drag.current = null;
      dispatch({ kind: "connectFrom", id });
    },
  };

  // Dry-run playback colours the farm wave by wave.
  const looks = useMemo(() => {
    if (step === null || !dry) return null;
    const m: Record<string, NodeLook> = {};
    for (const st of dry.result.steps) {
      const owner = st.node.split(".")[0]!;
      if (st.step < step) m[owner] = st.status === "skipped" ? "skipped" : st.status === "failed" ? "failed" : "done";
      else if (st.step === step) m[owner] = "running";
    }
    return m;
  }, [step, dry]);

  const view: FarmView = useMemo(() => {
    const v = farmView(null, layout);
    if (looks) v.nodes = v.nodes.map((n) => ({ ...n, look: looks[n.id] ?? "idle" }));
    return v;
  }, [layout, looks]);

  const here = nodeAt(layout, s.cursor);
  const stale = !!dry && dry.hash !== JSON.stringify(layout);
  const flash = s.flash;
  const hint = nextHint(layout, checked.issues);
  const backToFarm = () => farmRef.current?.focus();

  return (
    <div className="build" data-testid="build-mode">
      <div className="build-toolbar" role="toolbar" aria-label="Build tools">
        <span className="muted small">{layout.name}</span>
        <button onClick={() => dispatch({ kind: "undo" })} disabled={!s.history.past.length} title="Ctrl+Z" data-testid="undo">
          Undo
        </button>
        <button onClick={() => dispatch({ kind: "redo" })} disabled={!s.history.future.length} title="Ctrl+Shift+Z" data-testid="redo">
          Redo
        </button>
        <button onClick={() => dispatch({ kind: "tidy" })} title="T" data-testid="tidy">
          Tidy
        </button>
        <button onClick={() => dispatch({ kind: "toggleView" })} title="V" data-testid="toggle-view" aria-pressed={s.view === "plan"}>
          {s.view === "plan" ? "Farm view" : "Plan view"}
        </button>
        <button onClick={() => void walk()} title="D" data-testid="walk">
          Walk the fields
        </button>
        <span className="grow" />
        <button onClick={() => setTab("library")} data-testid="open-library">
          Blueprints…
        </button>
        <button onClick={() => setTab("save")} title="Ctrl+S" data-testid="open-save">
          Save as Blueprint
        </button>
        <button onClick={() => dispatch({ kind: "edit", layout: emptyLayout(), flash: { text: "A new farm. Ctrl+Z brings the old one back.", tone: "info" } })} data-testid="new-farm">
          New farm
        </button>
        <button onClick={() => dispatch({ kind: "help" })} title="?" aria-pressed={s.help}>
          Keys
        </button>
      </div>
      <div className="build-main">
        <nav className="palette" aria-label="Buildings">
          {PALETTE.map((p) => (
            <button
              key={p.type}
              className={`pal ${s.armed === p.type ? "sel" : ""}`}
              disabled={!p.available}
              title={`${p.label}: ${p.plain}`}
              data-testid={`pal-${p.type}`}
              onPointerDown={() => {
                if (!p.available) return;
                drag.current = { kind: "palette", type: p.type };
                dispatch({ kind: "arm", type: p.type });
              }}
              onClick={() => farmRef.current?.focus()}
            >
              <kbd>{p.key}</kbd> {p.label}
              {!p.available && <span className="muted small"> (M4)</span>}
            </button>
          ))}
        </nav>
        <section
          className="farm build-farm"
          ref={farmRef}
          tabIndex={0}
          onKeyDown={onKey}
          onPointerLeave={() => setHover(null)}
          onPointerUp={() => {
            if (drag.current?.kind === "palette") drag.current = null;
          }}
          aria-label={`Farm grid. Cursor at column ${s.cursor[0] + 1}, row ${s.cursor[1] + 1}${here ? `, on ${here.label ?? TYPE_LABELS[here.type]}` : ""}. Press ? for keys.`}
          data-testid="farm"
        >
          {s.view === "plan" ? <PlanView view={view} edit={edit} waves={plan ? Object.fromEntries(Object.entries(plan.nodes).map(([k, v]) => [k, v.wave])) : undefined} /> : <FarmScene view={view} water="build mode" onOpen={() => {}} edit={edit} />}
          {s.chooser && (
            <div className="chooser" data-testid="chooser" role="listbox" aria-label="How to connect">
              {s.chooser.options.map((o, i) => (
                <button key={i} role="option" aria-selected={i === 0} onPointerDown={(e) => e.stopPropagation()} onClick={() => dispatch({ kind: "choose", index: i })}>
                  <kbd>{i + 1}</kbd> {o.label}
                  {o.kind === "channel" ? " (channel)" : ""}
                </button>
              ))}
            </div>
          )}
          {s.help && (
            <div className="keys-help" data-testid="keys-help">
              <h4>Build keys</h4>
              <table>
                <tbody>
                  {KEYS.map(([k, v]) => (
                    <tr key={k}>
                      <th>{k}</th>
                      <td>{v}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <div className={`hintbar ${flash ? `tone-${flash.tone}` : ""}`} role="status" aria-live="polite" data-testid="hint">
            {flash ? flash.text : hint}
          </div>
        </section>
        <aside className="side">
          <nav className="tabs">
            <button className={tab === "building" ? "sel" : ""} onClick={() => setTab("building")}>
              {here ? "Building" : "Farm"} {errors.length > 0 && <span className="chip bad-chip">{errors.length}</span>}
            </button>
            <button className={tab === "dry" ? "sel" : ""} onClick={() => setTab("dry")} data-testid="tab-dry">
              Walk the fields
            </button>
            <button className={tab === "library" ? "sel" : ""} onClick={() => setTab("library")}>
              Blueprints
            </button>
          </nav>
          {tab === "building" &&
            (here ? (
              <ConfigPanel
                key={here.id}
                layout={layout}
                node={here}
                roster={roster}
                plan={plan}
                issues={checked.issues}
                focusToken={s.focusPanel}
                onChange={(next, f) => dispatch({ kind: "edit", layout: next, ...(f ? { flash: f } : {}) })}
                onDelete={() => {
                  dispatch({ kind: "delete" });
                  backToFarm();
                }}
                onDone={backToFarm}
              />
            ) : (
              <FarmPanel
                layout={layout}
                issues={checked.issues}
                plan={plan}
                onChange={(next) => dispatch({ kind: "edit", layout: next })}
                onJump={(id) => {
                  const n = nodeById(layout, id);
                  if (n) dispatch({ kind: "setCursor", at: [n.pos[0], n.pos[1]] });
                  backToFarm();
                }}
              />
            ))}
          {tab === "dry" && <DryRunPanel layout={layout} result={dry?.result ?? null} stale={stale} busy={dryBusy} gauges={gauges} step={step} onGauges={setGauges} onRun={() => void walk()} onStep={setStep} />}
          {tab === "library" && (
            <LibraryPanel
              blueprints={blueprints}
              current={layout.id}
              onOpen={(b, copy) => {
                const l = copy ? duplicateLayout(b.layout, blueprints.map((x) => x.id)) : b.layout;
                dispatch({ kind: "edit", layout: l, flash: { text: `Opened "${l.name}". Ctrl+Z goes back to the farm you had.`, tone: "info" } });
                setTab("building");
                backToFarm();
              }}
              onRemove={(b) => {
                api
                  .removeBlueprint(b.id)
                  .then(() => {
                    onBlueprintsChanged();
                    dispatch({ kind: "edit", layout, flash: { text: `Removed "${b.name}" from the library (its file moved to Blueprints/_removed/).`, tone: "info" } });
                  })
                  .catch((e: Error) => dispatch({ kind: "edit", layout, flash: { text: e.message, tone: "bad" } }));
              }}
            />
          )}
          {tab === "save" && <SavePanel layout={layout} blueprints={blueprints} onSave={(l) => void save(l)} busy={saving} />}
        </aside>
      </div>
    </div>
  );
}
