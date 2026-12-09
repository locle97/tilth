/**
 * Rule expressions (design §7.2): a small JsonLogic-style JSON used by Rain
 * Gauges and rule-mode Crossroads. Operators `==`, `!=`, `<`, `<=`, `>`, `>=`,
 * `and`, `or`, `not`, `in`, `contains`, `var`. No string evaluation and no
 * function calls, so evaluating a rule from an imported Blueprint is safe.
 */

export const RULE_OPERATORS = ["==", "!=", "<", "<=", ">", ">=", "and", "or", "not", "in", "contains", "var"] as const;

/** Variables a rule may read. `meta.<key>` and `seed.<key>` take any key. */
export const RULE_VARS = ["review.score", "review.verdict", "review.blocking", "input.words", "loop.iteration"] as const;
const VAR_PREFIXES = ["meta.", "seed."];

export type RuleVars = Record<string, unknown>;

/** Problems with a rule's shape, empty when it is fine. */
export function checkRule(expr: unknown, depth = 0): string[] {
  if (depth > 8) return ["The rule is nested too deeply."];
  if (expr === null || typeof expr !== "object") return [];
  if (Array.isArray(expr)) return expr.flatMap((e) => checkRule(e, depth + 1));
  const keys = Object.keys(expr);
  if (keys.length !== 1) return [`A rule step must have exactly one operator, found ${keys.length ? keys.join(", ") : "none"}.`];
  const op = keys[0]!;
  if (!(RULE_OPERATORS as readonly string[]).includes(op)) return [`Unknown operator "${op}".`];
  const arg = (expr as Record<string, unknown>)[op];
  if (op === "var") {
    const name = Array.isArray(arg) ? arg[0] : arg;
    if (typeof name !== "string") return ["A var must name a variable."];
    if (!(RULE_VARS as readonly string[]).includes(name) && !VAR_PREFIXES.some((p) => name.startsWith(p) && name.length > p.length)) {
      return [`Unknown variable "${name}".`];
    }
    return [];
  }
  const args = Array.isArray(arg) ? arg : [arg];
  if (op === "not" && args.length !== 1) return ['"not" takes one argument.'];
  if (["==", "!=", "<", "<=", ">", ">=", "in", "contains"].includes(op) && args.length !== 2) return [`"${op}" takes two arguments.`];
  if ((op === "and" || op === "or") && args.length < 1) return [`"${op}" needs at least one argument.`];
  return args.flatMap((a) => checkRule(a, depth + 1));
}

function read(vars: RuleVars, name: string): unknown {
  return Object.prototype.hasOwnProperty.call(vars, name) ? vars[name] : null;
}

function num(v: unknown): number | null {
  return typeof v === "number" && Number.isFinite(v) ? v : null;
}

/** Evaluates a rule. Anything malformed or of the wrong type evaluates to false, never throws. */
export function evaluateRule(expr: unknown, vars: RuleVars): unknown {
  if (expr === null || typeof expr !== "object") return expr;
  if (Array.isArray(expr)) return expr.map((e) => evaluateRule(e, vars));
  const [op] = Object.keys(expr);
  if (!op) return null;
  const raw = (expr as Record<string, unknown>)[op];
  if (op === "var") {
    const name = Array.isArray(raw) ? raw[0] : raw;
    const fallback = Array.isArray(raw) ? raw[1] : undefined;
    const v = typeof name === "string" ? read(vars, name) : null;
    return v === null && fallback !== undefined ? fallback : v;
  }
  const args = (Array.isArray(raw) ? raw : [raw]).map((a) => evaluateRule(a, vars));
  const [a, b] = args;
  const cmp = (f: (x: number, y: number) => boolean) => {
    const x = num(a);
    const y = num(b);
    return x !== null && y !== null && f(x, y);
  };
  switch (op) {
    case "==":
      return a === b;
    case "!=":
      return a !== b;
    case "<":
      return cmp((x, y) => x < y);
    case "<=":
      return cmp((x, y) => x <= y);
    case ">":
      return cmp((x, y) => x > y);
    case ">=":
      return cmp((x, y) => x >= y);
    case "and":
      return args.every((x) => x === true);
    case "or":
      return args.some((x) => x === true);
    case "not":
      return a !== true;
    case "in":
      return Array.isArray(b) ? b.includes(a) : typeof b === "string" && typeof a === "string" && b.includes(a);
    case "contains":
      return Array.isArray(a) ? a.includes(b) : typeof a === "string" && typeof b === "string" && a.includes(b);
    default:
      return null;
  }
}

/** True only when the rule evaluates to exactly `true`. */
export function ruleHolds(expr: unknown, vars: RuleVars): boolean {
  return evaluateRule(expr, vars) === true;
}
