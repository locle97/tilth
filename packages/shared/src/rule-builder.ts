/**
 * The rule-expression builder behind the Rain Gauge panel (design §7.2: "the
 * editor builds them with dropdowns"). A form is a list of clauses, each a
 * variable, an operator and a value picked from fixed lists, joined by "all"
 * or "any". Every form builds a rule that `checkRule` accepts, so a rule made
 * in the editor can never be malformed.
 */
import { checkRule } from "./rules.ts";

export type RuleOp = "==" | "!=" | "<" | "<=" | ">" | ">=";
export type RuleVarName = "review.score" | "review.verdict" | "review.blocking" | "input.words" | "loop.iteration";

export interface RuleField {
  label: string;
  ops: RuleOp[];
  values: (number | string)[];
}

const NUMERIC: RuleOp[] = [">=", ">", "==", "!=", "<=", "<"];

export const RULE_FIELDS: Record<RuleVarName, RuleField> = {
  "review.score": { label: "review score (lowest)", ops: NUMERIC, values: [1, 2, 3, 4, 5] },
  "review.verdict": { label: "review verdict (strictest)", ops: ["==", "!="], values: ["pass", "revise"] },
  "review.blocking": { label: "blocking issues (total)", ops: NUMERIC, values: [0, 1, 2, 3, 5] },
  "input.words": { label: "words in the piece", ops: NUMERIC, values: [100, 200, 300, 500, 800, 1000, 1500, 2000, 3000] },
  "loop.iteration": { label: "pass number (0 = first)", ops: NUMERIC, values: [0, 1, 2, 3] },
};

export const OP_LABELS: Record<RuleOp, string> = { "==": "is", "!=": "is not", "<": "is below", "<=": "is at most", ">": "is above", ">=": "is at least" };

export interface RuleClause {
  var: RuleVarName;
  op: RuleOp;
  value: number | string;
}

export interface RuleForm {
  join: "and" | "or";
  clauses: RuleClause[];
}

export const MAX_CLAUSES = 4;
export const DEFAULT_RULE_FORM: RuleForm = { join: "and", clauses: [{ var: "review.score", op: ">=", value: 4 }] };

/** A clause with its operator and value pulled back into the field's lists. */
export function fixClause(c: RuleClause): RuleClause {
  const f = RULE_FIELDS[c.var] ?? RULE_FIELDS["review.score"];
  const v = RULE_FIELDS[c.var] ? c.var : "review.score";
  return { var: v, op: f.ops.includes(c.op) ? c.op : f.ops[0]!, value: f.values.includes(c.value) ? c.value : f.values[Math.min(f.values.length - 1, 3)]! };
}

export function buildRule(form: RuleForm): unknown {
  const clauses = (form.clauses.length ? form.clauses : DEFAULT_RULE_FORM.clauses).slice(0, MAX_CLAUSES).map(fixClause);
  const parts = clauses.map((c) => ({ [c.op]: [{ var: c.var }, c.value] }));
  return parts.length === 1 ? parts[0] : { [form.join]: parts };
}

function clauseOf(expr: unknown): RuleClause | null {
  if (!expr || typeof expr !== "object" || Array.isArray(expr)) return null;
  const keys = Object.keys(expr);
  if (keys.length !== 1) return null;
  const op = keys[0] as RuleOp;
  if (!(op in OP_LABELS)) return null;
  const args = (expr as Record<string, unknown>)[op];
  if (!Array.isArray(args) || args.length !== 2) return null;
  const [l, r] = args as [unknown, unknown];
  const name = l && typeof l === "object" && !Array.isArray(l) ? (l as { var?: unknown }).var : undefined;
  if (typeof name !== "string" || !(name in RULE_FIELDS)) return null;
  const f = RULE_FIELDS[name as RuleVarName];
  if (!f.ops.includes(op) || !f.values.includes(r as number | string)) return null;
  return { var: name as RuleVarName, op, value: r as number | string };
}

/** The form for a rule, or null when the rule is not one the dropdowns can show (a hand-written or imported rule). */
export function parseRuleForm(expr: unknown): RuleForm | null {
  const one = clauseOf(expr);
  if (one) return { join: "and", clauses: [one] };
  if (!expr || typeof expr !== "object" || Array.isArray(expr)) return null;
  const keys = Object.keys(expr);
  if (keys.length !== 1 || (keys[0] !== "and" && keys[0] !== "or")) return null;
  const list = (expr as Record<string, unknown>)[keys[0]];
  if (!Array.isArray(list) || !list.length || list.length > MAX_CLAUSES) return null;
  const clauses = list.map(clauseOf);
  if (clauses.some((c) => !c)) return null;
  return { join: keys[0], clauses: clauses as RuleClause[] };
}

/** Plain words for a rule, for the gauge's label and the dry run. */
export function describeRule(expr: unknown): string {
  const form = parseRuleForm(expr);
  if (!form) return checkRule(expr).length ? "a rule that does not work" : "a custom rule";
  return form.clauses.map((c) => `${RULE_FIELDS[c.var].label} ${OP_LABELS[c.op]} ${c.value}`).join(form.join === "and" ? " and " : " or ");
}
