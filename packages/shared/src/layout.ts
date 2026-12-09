/**
 * Layout document `tilth.layout/1` (design §7.1–§7.3).
 *
 * The Zod schema checks shapes and fills defaults. It is deliberately lenient
 * about ranges and required fields: those are validator rules with their own
 * IDs (V05, V11, ...), so a layout with `max_iterations: 9` parses and is then
 * rejected by V05 with a reason the editor can show on the building. Anything
 * the schema itself rejects (unknown node type, wrong JSON types) is reported
 * as V00.
 */
import { z } from "zod";

export const LAYOUT_SCHEMA_ID = "tilth.layout/1";

export const NODE_TYPES = ["seed_shed", "plot", "barn", "inspector_hut", "crossroads", "rain_gauge", "long_table", "market_stall"] as const;
export type NodeType = (typeof NODE_TYPES)[number];

/** Node types that start an agent run. */
export const AGENT_NODE_TYPES: readonly NodeType[] = ["plot", "barn", "inspector_hut", "long_table", "market_stall"];
/** Node types the M2 engine can execute. Crossroads and Market Stall arrive with M4. */
export const ENGINE_NODE_TYPES: readonly NodeType[] = ["seed_shed", "plot", "barn", "inspector_hut", "rain_gauge", "long_table"];

const tier = z.enum(["fast", "standard", "deep"]);
const tierOrAuto = z.enum(["fast", "standard", "deep", "auto"]);
const board = z.enum(["none", "inputs", "full"]);

/** Rule expressions are plain JSON; their shape is checked by `checkRule` (rules.ts) under V11. */
const ruleExpr: z.ZodType<unknown> = z.unknown();

export const seedConfigSchema = z.object({
  brain_notes: z.array(z.string()).default([]),
  brain_search: z.object({ query: z.string().default("{{task}}"), top_k: z.number().int().default(5) }).default({ query: "{{task}}", top_k: 5 }),
  ask_user_fields: z.array(z.object({ key: z.string(), label: z.string() })).default([]),
});

export const plotConfigSchema = z.object({
  agent: z.string().optional(),
  piece: z.string().default("{{task}}"),
  model: tierOrAuto.default("standard"),
  /** Absent: the farmhand's own default tools. Present (even empty): exactly these. */
  tools: z.array(z.string()).optional(),
  board: board.default("inputs"),
  timeout_s: z.number().int().default(300),
  on_fail: z.enum(["halt", "skip", "retry_then_skip"]).default("halt"),
});

export const barnConfigSchema = z.object({
  mode: z.enum(["merge", "pick_or_blend"]).default("merge"),
  min_inputs: z.number().int().default(1),
  agent: z.string().default("foreman"),
  model: tierOrAuto.default("standard"),
  /** Extra instructions for the merge. A one-input merge Barn with no piece is a pass-through (Appendix A). */
  piece: z.string().optional(),
  save_to: z.string().optional(),
  tools: z.array(z.string()).optional(),
  timeout_s: z.number().int().default(300),
});

export const hutConfigSchema = z.object({
  agent: z.string().optional(),
  angle: z.string().optional(),
  rubric: z.array(z.string()).default([]),
  model: tierOrAuto.default("standard"),
  tools: z.array(z.string()).optional(),
  timeout_s: z.number().int().default(300),
});

const crossroadsConfig = z.object({
  mode: z.enum(["rule", "judge"]).default("rule"),
  branches: z.array(z.object({ port: z.string(), label: z.string(), when: ruleExpr.optional() })).default([]),
  default: z.string().optional(),
});

export const gaugeConfigSchema = z.object({
  condition: ruleExpr.optional(),
  max_iterations: z.number().default(2),
  on_exhausted: z.enum(["pass_with_flag", "halt", "ask_user"]).default("pass_with_flag"),
});

export const tableConfigSchema = z.object({
  rounds: z.number().int().default(1),
  model: tier.default("standard"),
  timeout_s: z.number().int().default(300),
});

const stallConfig = z.object({
  action: z.string().optional(),
  connector_tool: z.string().optional(),
  payload_template: z.record(z.string(), z.unknown()).default({}),
  gate: z.string().default("user"),
});

const pos = z.tuple([z.number(), z.number()]);
const base = { id: z.string(), pos: pos.default([0, 0]), label: z.string().optional() };

export const nodeSchema = z.discriminatedUnion("type", [
  z.object({ ...base, type: z.literal("seed_shed"), config: seedConfigSchema.default(seedConfigSchema.parse({})) }),
  z.object({ ...base, type: z.literal("plot"), config: plotConfigSchema.default(plotConfigSchema.parse({})) }),
  z.object({ ...base, type: z.literal("barn"), config: barnConfigSchema.default(barnConfigSchema.parse({})) }),
  z.object({ ...base, type: z.literal("inspector_hut"), config: hutConfigSchema.default(hutConfigSchema.parse({})) }),
  z.object({ ...base, type: z.literal("crossroads"), config: crossroadsConfig.default(crossroadsConfig.parse({})) }),
  z.object({ ...base, type: z.literal("rain_gauge"), config: gaugeConfigSchema.default(gaugeConfigSchema.parse({})) }),
  z.object({ ...base, type: z.literal("long_table"), config: tableConfigSchema.default(tableConfigSchema.parse({})) }),
  z.object({ ...base, type: z.literal("market_stall"), config: stallConfig.default(stallConfig.parse({})) }),
]);

export const edgeSchema = z.object({
  from: z.string(),
  to: z.string(),
  kind: z.enum(["path", "channel"]).default("path"),
});

export const layoutSchema = z.object({
  schema: z.literal(LAYOUT_SCHEMA_ID),
  id: z.string(),
  name: z.string().default(""),
  description: z.string().optional(),
  grid: z.object({ w: z.number().int(), h: z.number().int() }).default({ w: 16, h: 12 }),
  limits: z
    .object({
      max_runs: z.number().int().default(12),
      max_buckets: z.number().default(60),
      max_wall_minutes: z.number().default(30),
    })
    .default({ max_runs: 12, max_buckets: 60, max_wall_minutes: 30 }),
  /** Blueprint metadata (name, description, author, tags). */
  meta: z.record(z.string(), z.unknown()).optional(),
  nodes: z.array(nodeSchema),
  edges: z.array(edgeSchema).default([]),
});

export type Layout = z.infer<typeof layoutSchema>;
export type LayoutNode = z.infer<typeof nodeSchema>;
export type LayoutEdge = z.infer<typeof edgeSchema>;
export type NodeOf<T extends NodeType> = Extract<LayoutNode, { type: T }>;
export type PlotConfig = z.infer<typeof plotConfigSchema>;
export type BarnConfig = z.infer<typeof barnConfigSchema>;
export type HutConfig = z.infer<typeof hutConfigSchema>;
export type GaugeConfig = z.infer<typeof gaugeConfigSchema>;
export type TableConfig = z.infer<typeof tableConfigSchema>;
export type SeedConfig = z.infer<typeof seedConfigSchema>;

export interface Issue {
  rule: string;
  level: "error" | "warning";
  message: string;
  /** The building to put the scarecrow (error) or crow (warning) on. */
  node?: string;
  edge?: number;
}

export type ParseResult = { ok: true; layout: Layout } | { ok: false; issues: Issue[] };

/** Parse and normalise (§7.5 step 1). */
export function parseLayout(raw: unknown): ParseResult {
  const r = layoutSchema.safeParse(raw);
  if (r.success) return { ok: true, layout: r.data };
  return {
    ok: false,
    issues: r.error.issues.slice(0, 20).map((i) => ({
      rule: "V00",
      level: "error" as const,
      message: `The layout file is not valid ${LAYOUT_SCHEMA_ID}: ${i.path.join(".") || "(root)"}: ${i.message}`,
    })),
  };
}

// ---- ports (§7.2) ----

export interface PortSpec {
  name: string;
  min: number;
  max: number;
}

export function inPorts(type: NodeType): PortSpec[] {
  switch (type) {
    case "seed_shed":
      return [];
    case "plot":
      return [{ name: "in", min: 1, max: 4 }];
    case "barn":
      return [{ name: "in", min: 1, max: 6 }];
    case "inspector_hut":
      return [
        { name: "in", min: 1, max: 1 },
        { name: "refs", min: 0, max: 3 },
      ];
    case "crossroads":
      return [{ name: "in", min: 1, max: 1 }];
    case "rain_gauge":
      return [
        { name: "in", min: 1, max: 1 },
        { name: "review", min: 0, max: 3 },
      ];
    case "long_table":
      return [{ name: "in", min: 2, max: 4 }];
    case "market_stall":
      return [{ name: "in", min: 1, max: 1 }];
  }
}

/** Out-ports. A Long Table has one `out_<i>` per input; a Crossroads one per branch. */
export function outPorts(node: LayoutNode, inputCount = 4): string[] {
  switch (node.type) {
    case "seed_shed":
    case "plot":
    case "barn":
      return ["out"];
    case "inspector_hut":
      return ["out", "through"];
    case "crossroads":
      return node.config.branches.map((b) => b.port);
    case "rain_gauge":
      return ["pass", "retry"];
    case "long_table":
      return Array.from({ length: Math.max(1, inputCount) }, (_, i) => `out_${i + 1}`);
    case "market_stall":
      return ["receipt"];
  }
}

export function splitRef(ref: string): { node: string; port: string } {
  const i = ref.lastIndexOf(".");
  return i < 0 ? { node: ref, port: "" } : { node: ref.slice(0, i), port: ref.slice(i + 1) };
}

/** The agent a node's run belongs to, when it has one. */
export function nodeAgent(node: LayoutNode): string | null {
  switch (node.type) {
    case "plot":
    case "inspector_hut":
      return node.config.agent ?? null;
    case "barn":
      return node.config.agent;
    case "market_stall":
      return "foreman";
    default:
      return null;
  }
}

/** Canonical JSON (sorted keys) for hashing and comparison. */
export function canonicalJson(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonicalJson).join(",")}]`;
  if (v && typeof v === "object") {
    const o = v as Record<string, unknown>;
    return `{${Object.keys(o)
      .filter((k) => o[k] !== undefined)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonicalJson(o[k])}`)
      .join(",")}}`;
  }
  return JSON.stringify(v);
}

/** cyrb53-style 53-bit hash, twice with different seeds: a pure, browser-safe layout fingerprint. */
export function hashString(s: string): string {
  const h = (seed: number) => {
    let h1 = 0xdeadbeef ^ seed;
    let h2 = 0x41c6ce57 ^ seed;
    for (let i = 0; i < s.length; i++) {
      const ch = s.charCodeAt(i);
      h1 = Math.imul(h1 ^ ch, 2654435761);
      h2 = Math.imul(h2 ^ ch, 1597334677);
    }
    h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
    h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
    return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(16).padStart(14, "0");
  };
  return h(0) + h(1);
}

/**
 * The layout hash ignores grid positions and labels: "grid position is
 * cosmetic, the graph is the truth" (§5.1).
 */
export function layoutHash(l: Layout): string {
  const graph = {
    schema: l.schema,
    limits: l.limits,
    nodes: [...l.nodes].sort((a, b) => a.id.localeCompare(b.id)).map((n) => ({ id: n.id, type: n.type, config: n.config })),
    edges: [...l.edges].map((e) => `${e.kind}:${e.from}->${e.to}`).sort(),
  };
  return hashString(canonicalJson(graph));
}
