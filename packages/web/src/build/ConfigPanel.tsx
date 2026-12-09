import { useEffect, useRef, useState, type ReactNode } from "react";
import {
  DEFAULT_RULE_FORM,
  MAX_CLAUSES,
  OP_LABELS,
  RULE_FIELDS,
  buildRule,
  describeRule,
  edgesOf,
  formatBuckets,
  inCount,
  parseRuleForm,
  portLabel,
  removeEdge,
  setLabel,
  setLayoutFields,
  splitRef,
  updateConfig,
  type FarmhandView,
  type Issue,
  type Layout,
  type LayoutNode,
  type PlanSummary,
  type RuleClause,
  type RuleForm,
  type RuleOp,
  type RuleVarName,
} from "@tilth/shared";
import { TYPE_LABELS } from "../farm-state.ts";
import type { Flash } from "./editor-state.ts";

/**
 * Side panels for every M2 building (design §5.3, §7.2; TIL-75, TIL-76). Every
 * setting is a dropdown, a checkbox or a text box: nothing here needs JSON.
 * Text commits when the box loses focus or on Enter, so one edit is one undo step.
 */

type Change = (next: Layout, flash?: Flash) => void;

function Field({ label, hint, children }: { label: string; hint?: ReactNode; children: ReactNode }) {
  return (
    <label className="field">
      <span className="field-label">{label}</span>
      {children}
      {hint && <span className="field-hint">{hint}</span>}
    </label>
  );
}

/** A text box that commits on blur or Enter (Shift+Enter for a new line in a text area). */
function TextCommit({ value, onCommit, multiline, maxLength, placeholder, testid }: { value: string; onCommit: (v: string) => void; multiline?: boolean; maxLength?: number; placeholder?: string; testid?: string }) {
  const [v, setV] = useState(value);
  // A new value from outside (undo, another building) replaces what is in the box.
  const [prev, setPrev] = useState(value);
  if (prev !== value) {
    setPrev(value);
    setV(value);
  }
  const done = () => {
    if (v !== value) onCommit(v);
  };
  const common = {
    value: v,
    placeholder,
    maxLength,
    "data-testid": testid,
    onChange: (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => setV(e.target.value),
    onBlur: done,
    onKeyDown: (e: React.KeyboardEvent) => {
      if (e.key === "Enter" && !(multiline && e.shiftKey)) {
        e.preventDefault();
        done();
      }
    },
  };
  return multiline ? <textarea rows={4} {...common} /> : <input type="text" {...common} />;
}

function Select<T extends string | number>({ value, options, onChange, testid }: { value: T; options: { value: T; label: string }[]; onChange: (v: T) => void; testid?: string }) {
  return (
    <select
      value={String(value)}
      data-testid={testid}
      onChange={(e) => {
        const o = options.find((x) => String(x.value) === e.target.value);
        if (o) onChange(o.value);
      }}
    >
      {options.map((o) => (
        <option key={String(o.value)} value={String(o.value)}>
          {o.label}
        </option>
      ))}
    </select>
  );
}

/** A short list of lines (rubric, pinned notes) with add and remove. */
function ListEditor({ items, max, placeholder, onCommit, testid }: { items: string[]; max: number; placeholder: string; onCommit: (v: string[]) => void; testid?: string }) {
  const [draft, setDraft] = useState("");
  const add = () => {
    const t = draft.trim();
    if (!t || items.length >= max) return;
    onCommit([...items, t]);
    setDraft("");
  };
  return (
    <div className="list-editor" data-testid={testid}>
      {items.map((it, i) => (
        <div key={i} className="row">
          <span className="grow">{it}</span>
          <button type="button" className="link" aria-label={`Remove ${it}`} onClick={() => onCommit(items.filter((_, j) => j !== i))}>
            remove
          </button>
        </div>
      ))}
      {items.length < max && (
        <div className="row">
          <input
            type="text"
            value={draft}
            placeholder={placeholder}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                add();
              }
            }}
          />
          <button type="button" onClick={add} disabled={!draft.trim()}>
            Add
          </button>
        </div>
      )}
    </div>
  );
}

const TIERS = [
  { value: "fast", label: "Fast (cheapest)" },
  { value: "standard", label: "Standard" },
  { value: "deep", label: "Deep (about 5× the water)" },
] as const;
const BOARD = [
  { value: "none", label: "Nothing (only its inputs)" },
  { value: "inputs", label: "Its inputs and notes for it" },
  { value: "full", label: "The whole board" },
] as const;
const TIMEOUTS = [60, 120, 300, 600, 900].map((v) => ({ value: v, label: `${v / 60} min` }));
const READ_TOOLS = [
  { id: "web_search", label: "Web search" },
  { id: "web_fetch", label: "Read web pages" },
];

function AgentPicker({ value, roster, onChange, allowForeman }: { value: string | undefined; roster: FarmhandView[]; onChange: (v: string) => void; allowForeman?: boolean }) {
  const hands = roster.filter((h) => allowForeman || h.id !== "foreman");
  const known = hands.some((h) => h.id === value);
  const options = [
    ...(!known ? [{ value: value ?? "", label: value ? `${value} (not on the roster)` : "Pick a farmhand" }] : []),
    ...hands.map((h) => ({ value: h.id, label: `${h.name}, ${h.role}${h.rules.length ? ` · ${h.rules.length} trait${h.rules.length === 1 ? "" : "s"}` : ""}` })),
  ];
  return <Select value={value ?? ""} options={options} onChange={onChange} testid="cfg-agent" />;
}

function ToolsPicker({ tools, hand, onChange }: { tools: string[] | undefined; hand: FarmhandView | undefined; onChange: (v: string[] | undefined) => void }) {
  const own = tools === undefined;
  return (
    <div className="tools">
      <label className="check">
        <input type="checkbox" checked={own} onChange={(e) => onChange(e.target.checked ? undefined : [])} /> Use the farmhand's own tools
        {hand && <span className="muted"> ({hand.tools.length ? hand.tools.join(", ") : "none"})</span>}
      </label>
      {!own &&
        READ_TOOLS.map((t) => (
          <label key={t.id} className="check">
            <input type="checkbox" checked={tools.includes(t.id)} onChange={(e) => onChange(e.target.checked ? [...tools, t.id] : tools.filter((x) => x !== t.id))} /> {t.label}
          </label>
        ))}
      <span className="field-hint">Only read-only tools can be given to a building; sending and writing happen at a Market Stall (M4).</span>
    </div>
  );
}

/** The rule builder: variable, operator and value from dropdowns, joined by all/any (TIL-76). */
export function RuleBuilder({ value, onChange }: { value: unknown; onChange: (rule: unknown) => void }) {
  const form = parseRuleForm(value);
  if (!form) {
    return (
      <div className="notice warn small">
        <div>This gauge has a rule the dropdowns cannot show ({describeRule(value)}).</div>
        <button type="button" onClick={() => onChange(buildRule(DEFAULT_RULE_FORM))}>
          Replace it with a simple rule
        </button>
      </div>
    );
  }
  const set = (f: RuleForm) => onChange(buildRule(f));
  const setClause = (i: number, c: Partial<RuleClause>) => {
    const clauses = form.clauses.map((x, j) => (j === i ? { ...x, ...c } : x));
    if (c.var) {
      const f = RULE_FIELDS[c.var];
      const cur = clauses[i]!;
      clauses[i] = { var: c.var, op: f.ops.includes(cur.op) ? cur.op : f.ops[0]!, value: f.values.includes(cur.value) ? cur.value : f.values[Math.min(3, f.values.length - 1)]! };
    }
    set({ ...form, clauses });
  };
  return (
    <div className="rule" data-testid="rule-builder">
      {form.clauses.length > 1 && (
        <div className="row">
          Pass when
          <Select
            value={form.join}
            options={[
              { value: "and", label: "all of these hold" },
              { value: "or", label: "any of these holds" },
            ]}
            onChange={(join) => set({ ...form, join })}
          />
        </div>
      )}
      {form.clauses.map((c, i) => (
        <div className="row rule-row" key={i}>
          <Select value={c.var} options={(Object.keys(RULE_FIELDS) as RuleVarName[]).map((v) => ({ value: v, label: RULE_FIELDS[v].label }))} onChange={(v) => setClause(i, { var: v })} testid={`rule-var-${i}`} />
          <Select value={c.op} options={RULE_FIELDS[c.var].ops.map((o) => ({ value: o, label: OP_LABELS[o] }))} onChange={(op: RuleOp) => setClause(i, { op })} testid={`rule-op-${i}`} />
          <Select value={c.value} options={RULE_FIELDS[c.var].values.map((v) => ({ value: v, label: String(v) }))} onChange={(value) => setClause(i, { value })} testid={`rule-value-${i}`} />
          {form.clauses.length > 1 && (
            <button type="button" className="link" onClick={() => set({ ...form, clauses: form.clauses.filter((_, j) => j !== i) })} aria-label="Remove this condition">
              remove
            </button>
          )}
        </div>
      ))}
      {form.clauses.length < MAX_CLAUSES && (
        <button type="button" onClick={() => set({ ...form, clauses: [...form.clauses, { var: "review.blocking", op: "==", value: 0 }] })} data-testid="rule-add">
          Add a condition
        </button>
      )}
      <div className="field-hint">Reads: pass when {describeRule(buildRule(form))}.</div>
    </div>
  );
}

function NodeFields({ layout, node, roster, onChange }: { layout: Layout; node: LayoutNode; roster: FarmhandView[]; onChange: Change }) {
  const set = (patch: Record<string, unknown>) => onChange(updateConfig(layout, node.id, patch));
  const hand = (id: string | undefined) => roster.find((h) => h.id === id);
  switch (node.type) {
    case "seed_shed": {
      const c = node.config;
      return (
        <>
          <Field label="Search the Brain for" hint="{{task}} is the job's task.">
            <TextCommit value={c.brain_search.query} onCommit={(q) => set({ brain_search: { ...c.brain_search, query: q || "{{task}}" } })} />
          </Field>
          <Field label="Notes to bring from the search">
            <Select value={c.brain_search.top_k} options={Array.from({ length: 9 }, (_, i) => ({ value: i, label: i === 0 ? "None" : String(i) }))} onChange={(k) => set({ brain_search: { ...c.brain_search, top_k: k } })} />
          </Field>
          <Field label="Always bring these notes" hint="Brain-relative paths, at most 8, e.g. Farm/about-me.md">
            <ListEditor items={c.brain_notes} max={8} placeholder="Folder/note.md" onCommit={(v) => set({ brain_notes: v })} />
          </Field>
          <Field label="Ask me before starting" hint="Up to 4 questions; the answers go to every farmhand.">
            <ListEditor
              items={c.ask_user_fields.map((f) => f.label)}
              max={4}
              placeholder="e.g. Who is it for?"
              onCommit={(labels) => set({ ask_user_fields: labels.map((label, i) => ({ key: c.ask_user_fields[i]?.key ?? (label.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "").slice(0, 24) || `q${i + 1}`), label })) })}
            />
          </Field>
        </>
      );
    }
    case "plot": {
      const c = node.config;
      return (
        <>
          <Field label="Farmhand">
            <AgentPicker value={c.agent} roster={roster} onChange={(agent) => set({ agent })} />
          </Field>
          <Field label="Piece of work" hint={<>{"{{task}}"} is the job's task; the pieces that arrive are attached. {c.piece.length}/2,000</>}>
            <TextCommit value={c.piece} multiline maxLength={2000} onCommit={(piece) => set({ piece })} testid="cfg-piece" />
          </Field>
          <Field label="Model">
            <Select value={c.model === "auto" ? "standard" : c.model} options={[...TIERS]} onChange={(model) => set({ model })} />
          </Field>
          <Field label="Tools">
            <ToolsPicker tools={c.tools} hand={hand(c.agent)} onChange={(tools) => set({ tools })} />
          </Field>
          <Field label="Reads from the Notice Board">
            <Select value={c.board} options={[...BOARD]} onChange={(board) => set({ board })} />
          </Field>
          <Field label="Time limit">
            <Select value={c.timeout_s} options={TIMEOUTS.some((t) => t.value === c.timeout_s) ? TIMEOUTS : [{ value: c.timeout_s, label: `${c.timeout_s} s` }, ...TIMEOUTS]} onChange={(timeout_s) => set({ timeout_s })} />
          </Field>
          <Field label="If it fails">
            <Select
              value={c.on_fail}
              options={[
                { value: "halt", label: "Retry once, then stop the job" },
                { value: "skip", label: "Skip it and go on" },
                { value: "retry_then_skip", label: "Retry once, then skip it" },
              ]}
              onChange={(on_fail) => set({ on_fail })}
            />
          </Field>
        </>
      );
    }
    case "barn": {
      const c = node.config;
      const inputs = Math.max(1, inCount(layout, node.id));
      return (
        <>
          <Field label="What the Barn does">
            <Select
              value={c.mode}
              options={[
                { value: "merge", label: "Merge everything into one deliverable" },
                { value: "pick_or_blend", label: "Pick the best attempt, or blend them, and say why" },
              ]}
              onChange={(mode) => set({ mode })}
            />
          </Field>
          <Field label="Go ahead with at least" hint="Fewer than this and the job stops instead of delivering.">
            <Select value={Math.min(c.min_inputs, inputs)} options={Array.from({ length: inputs }, (_, i) => ({ value: i + 1, label: `${i + 1} of ${inputs} input${inputs === 1 ? "" : "s"}` }))} onChange={(min_inputs) => set({ min_inputs })} />
          </Field>
          <Field label="Farmhand">
            <AgentPicker value={c.agent} roster={roster} onChange={(agent) => set({ agent })} allowForeman />
          </Field>
          <Field label="Extra instructions" hint="Optional. With one input and none, the piece passes straight through (no run).">
            <TextCommit value={c.piece ?? ""} multiline maxLength={2000} onCommit={(piece) => set({ piece: piece.trim() ? piece : undefined })} />
          </Field>
          <Field label="Model">
            <Select value={c.model === "auto" ? "standard" : c.model} options={[...TIERS]} onChange={(model) => set({ model })} />
          </Field>
          <Field label="Time limit">
            <Select value={c.timeout_s} options={TIMEOUTS.some((t) => t.value === c.timeout_s) ? TIMEOUTS : [{ value: c.timeout_s, label: `${c.timeout_s} s` }, ...TIMEOUTS]} onChange={(timeout_s) => set({ timeout_s })} />
          </Field>
        </>
      );
    }
    case "inspector_hut": {
      const c = node.config;
      return (
        <>
          <Field label="Inspector">
            <AgentPicker value={c.agent} roster={roster} onChange={(agent) => set({ agent })} />
          </Field>
          <Field label="Reviews for" hint="One angle, e.g. factual accuracy, clarity and tone.">
            <TextCommit value={c.angle ?? ""} onCommit={(angle) => set({ angle })} testid="cfg-angle" />
          </Field>
          <Field label="Rubric" hint="At most 6 lines the review scores against.">
            <ListEditor items={c.rubric} max={6} placeholder="e.g. No invented numbers" onCommit={(rubric) => set({ rubric })} />
          </Field>
          <Field label="Model">
            <Select value={c.model === "auto" ? "standard" : c.model} options={[...TIERS]} onChange={(model) => set({ model })} />
          </Field>
          <Field label="Tools">
            <ToolsPicker tools={c.tools} hand={hand(c.agent)} onChange={(tools) => set({ tools })} />
          </Field>
          <Field label="Time limit">
            <Select value={c.timeout_s} options={TIMEOUTS.some((t) => t.value === c.timeout_s) ? TIMEOUTS : [{ value: c.timeout_s, label: `${c.timeout_s} s` }, ...TIMEOUTS]} onChange={(timeout_s) => set({ timeout_s })} />
          </Field>
        </>
      );
    }
    case "rain_gauge": {
      const c = node.config;
      return (
        <>
          <Field label="Pass the work on when">
            <RuleBuilder value={c.condition} onChange={(condition) => set({ condition })} />
          </Field>
          <Field label="Send it back at most" hint="Every loop has a limit (rule V05).">
            <Select value={Number.isInteger(c.max_iterations) && c.max_iterations >= 1 && c.max_iterations <= 3 ? c.max_iterations : 2} options={[1, 2, 3].map((v) => ({ value: v, label: `${v} time${v === 1 ? "" : "s"}` }))} onChange={(max_iterations) => set({ max_iterations })} />
          </Field>
          <Field label="When the passes run out">
            <Select
              value={c.on_exhausted}
              options={[
                { value: "pass_with_flag", label: "Deliver it with a quality flag" },
                { value: "ask_user", label: "Stop and ask me" },
                { value: "halt", label: "Stop the job" },
              ]}
              onChange={(on_exhausted) => set({ on_exhausted })}
            />
          </Field>
          <p className="field-hint">Draw the channel back by dragging from the gauge's port (or C) to a Plot or Long Table before it.</p>
        </>
      );
    }
    case "long_table": {
      const c = node.config;
      return (
        <>
          <Field label="Rounds" hint="Each round, every seat's farmhand reads the others' pieces and revises once. The board is always fully open here.">
            <Select value={c.rounds} options={[1, 2].map((v) => ({ value: v, label: `${v} round${v === 1 ? "" : "s"}` }))} onChange={(rounds) => set({ rounds })} />
          </Field>
          <Field label="Model">
            <Select value={c.model} options={[...TIERS]} onChange={(model) => set({ model })} />
          </Field>
          <Field label="Time limit">
            <Select value={c.timeout_s} options={TIMEOUTS.some((t) => t.value === c.timeout_s) ? TIMEOUTS : [{ value: c.timeout_s, label: `${c.timeout_s} s` }, ...TIMEOUTS]} onChange={(timeout_s) => set({ timeout_s })} />
          </Field>
        </>
      );
    }
    default:
      return <p className="muted">This building arrives in M4.</p>;
  }
}

export function ConfigPanel({
  layout,
  node,
  roster,
  plan,
  issues,
  focusToken,
  onChange,
  onDelete,
  onDone,
}: {
  layout: Layout;
  node: LayoutNode;
  roster: FarmhandView[];
  plan: PlanSummary | null;
  issues: Issue[];
  focusToken: number;
  onChange: Change;
  onDelete: () => void;
  onDone: () => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  const first = useRef(focusToken);
  useEffect(() => {
    if (focusToken === first.current) return;
    box.current?.querySelector<HTMLElement>("input, select, textarea, button")?.focus();
  }, [focusToken]);
  const mine = issues.filter((i) => i.node === node.id);
  const est = plan?.nodes[node.id];
  const conns = edgesOf(layout, node.id);
  const name = (id: string) => layout.nodes.find((n) => n.id === id)?.label ?? id;
  return (
    <div
      className="panel-body config"
      ref={box}
      data-testid="config-panel"
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          e.stopPropagation();
          (document.activeElement as HTMLElement | null)?.blur();
          onDone();
        }
      }}
    >
      <h3>
        {node.label ?? TYPE_LABELS[node.type]} <span className="muted small">({TYPE_LABELS[node.type]}, id {node.id})</span>
      </h3>
      {mine.map((i, k) => (
        <div key={k} className={`notice ${i.level === "error" ? "bad" : "warn"} small`} data-testid="node-issue">
          {i.level === "error" ? "⚠ " : ""}
          {i.message}
        </div>
      ))}
      <Field label="Name on the farm">
        <TextCommit value={node.label ?? ""} placeholder={TYPE_LABELS[node.type]} maxLength={40} onCommit={(v) => onChange(setLabel(layout, node.id, v))} testid="cfg-label" />
      </Field>
      <NodeFields layout={layout} node={node} roster={roster} onChange={onChange} />
      {est && (
        <p className="muted small" data-testid="node-estimate">
          About {formatBuckets(est.estimate.low)}–{formatBuckets(est.estimate.high)} buckets per run · wave {est.wave}
          {est.worstRuns > est.runs ? ` · up to ${est.worstRuns} runs with the loop` : ""}
          {est.passThrough ? " · passes straight through" : ""}
        </p>
      )}
      <h4>Connections</h4>
      {conns.length === 0 && <p className="muted small">None yet. Drag from the round port on the right of a building to another, or press C.</p>}
      <ul className="conns">
        {conns.map(({ index, edge, dir }) => {
          const f = splitRef(edge.from);
          const t = splitRef(edge.to);
          const other = dir === "in" ? f.node : t.node;
          const fromNode = layout.nodes.find((n) => n.id === f.node);
          const toNode = layout.nodes.find((n) => n.id === t.node);
          return (
            <li key={index}>
              <span className={edge.kind === "channel" ? "channel-text" : ""}>
                {dir === "in" ? "from" : "to"} {name(other)}: {portLabel(fromNode, f.port)} → {portLabel(toNode, t.port)}
                {edge.kind === "channel" ? " (channel)" : ""}
              </span>{" "}
              <button type="button" className="link" onClick={() => onChange(removeEdge(layout, index), { text: "Removed the connection.", tone: "info" })}>
                remove
              </button>
            </li>
          );
        })}
      </ul>
      <div className="row">
        <button type="button" onClick={onDelete} data-testid="cfg-delete">
          Remove building
        </button>
        <button type="button" onClick={onDone}>
          Back to the farm (Esc)
        </button>
      </div>
    </div>
  );
}

/** When the cursor is on an empty tile: the farm's name, limits and all its problems. */
export function FarmPanel({ layout, issues, plan, onChange, onJump }: { layout: Layout; issues: Issue[]; plan: PlanSummary | null; onChange: Change; onJump: (node: string) => void }) {
  const errors = issues.filter((i) => i.level === "error");
  const warnings = issues.filter((i) => i.level === "warning");
  return (
    <div className="panel-body config" data-testid="farm-panel">
      <h3>This farm</h3>
      <Field label="Name">
        <TextCommit value={layout.name} onCommit={(name) => onChange(setLayoutFields(layout, { name }))} maxLength={80} testid="farm-name" />
      </Field>
      <Field label="Description">
        <TextCommit value={layout.description ?? ""} multiline onCommit={(description) => onChange(setLayoutFields(layout, { description }))} maxLength={400} />
      </Field>
      <div className="row">
        <Field label="Most agent runs">
          <Select value={layout.limits.max_runs} options={[4, 6, 8, 12, 16, 20, 24, 30].concat([layout.limits.max_runs]).filter((v, i, a) => a.indexOf(v) === i).sort((a, b) => a - b).map((v) => ({ value: v, label: String(v) }))} onChange={(max_runs) => onChange(setLayoutFields(layout, { limits: { ...layout.limits, max_runs } }))} testid="farm-max-runs" />
        </Field>
        <Field label="Most buckets">
          <Select value={layout.limits.max_buckets} options={[20, 40, 60, 80, 100, 150, 200].concat([layout.limits.max_buckets]).filter((v, i, a) => a.indexOf(v) === i).sort((a, b) => a - b).map((v) => ({ value: v, label: String(v) }))} onChange={(max_buckets) => onChange(setLayoutFields(layout, { limits: { ...layout.limits, max_buckets } }))} />
        </Field>
      </div>
      {plan && (
        <p className="small">
          {plan.waves.length} waves · up to {plan.worstCaseRuns} runs · {formatBuckets(plan.estimate.low)}–{formatBuckets(plan.estimate.high)} buckets (Solo would cost about {formatBuckets(plan.solo.low)}–{formatBuckets(plan.solo.high)})
        </p>
      )}
      <h4>
        Problems {errors.length ? <span className="chip bad-chip">{errors.length}</span> : <span className="chip">none</span>}
      </h4>
      <ul className="problems" data-testid="problems">
        {[...errors, ...warnings].map((i, k) => (
          <li key={k} className={i.level === "error" ? "bad-text" : "warn"}>
            {i.node ? (
              <button type="button" className="link" onClick={() => onJump(i.node!)}>
                {layout.nodes.find((n) => n.id === i.node)?.label ?? i.node}
              </button>
            ) : null}
            {i.node ? ": " : ""}
            {i.message}
          </li>
        ))}
      </ul>
      {!errors.length && <p className="muted small">Ready. Walk the fields (D) to check the order for free, then type a task and press Start.</p>}
    </div>
  );
}
