/**
 * Validator test corpus (M2 deliverable): layouts with the rule each one must
 * trip, or none for the valid ones. Each case is built from a small base so
 * the reason it fails is the only thing that differs.
 */
import { STARTER_BLUEPRINTS } from "../src/index.ts";

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- test fixtures are mutated freely
type J = Record<string, any>;
export interface CorpusCase {
  name: string;
  layout: unknown;
  /** Error rule IDs that must be reported. Empty: the layout is valid. */
  errors: string[];
  /** Warning rule IDs that must be reported. */
  warnings?: string[];
}

const clone = <T>(x: T): T => JSON.parse(JSON.stringify(x)) as T;
const seed = (id = "seed", pos = [1, 6]) => ({ id, type: "seed_shed", pos, config: {} });
const plot = (id: string, agent = "tansy", config: J = {}) => ({ id, type: "plot", pos: [4, 6], config: { agent, piece: "{{task}}", ...config } });
const barn = (id = "barn", config: J = {}) => ({ id, type: "barn", pos: [8, 6], config });
const hut = (id: string, config: J = {}) => ({ id, type: "inspector_hut", pos: [6, 6], config: { agent: "juniper", angle: "clarity", ...config } });
const gauge = (id: string, config: J = {}) => ({ id, type: "rain_gauge", pos: [7, 6], config: { condition: { ">=": [{ var: "review.score" }, 4] }, ...config } });
const stall = (id: string, config: J = {}) => ({ id, type: "market_stall", pos: [10, 6], config: { action: "Send the newsletter", connector_tool: "connector:write", gate: "user", ...config } });
const path = (from: string, to: string) => ({ from, to, kind: "path" });
const channel = (from: string, to: string) => ({ from, to, kind: "channel" });
const layout = (nodes: J[], edges: J[], extra: J = {}) => ({ schema: "tilth.layout/1", id: "test", name: "test", nodes, edges, ...extra });

const solo = () => layout([seed(), plot("plot"), barn()], [path("seed.out", "plot.in"), path("plot.out", "barn.in")]);
/** Maker → hut → gauge (channel back to maker) → barn. */
const loop = (g: J = {}) =>
  layout(
    [seed(), plot("maker"), hut("check"), gauge("gauge", g), barn()],
    [path("seed.out", "maker.in"), path("maker.out", "check.in"), path("check.out", "gauge.review"), path("check.through", "gauge.in"), path("gauge.pass", "barn.in"), channel("gauge.retry", "maker.in")],
  );
const withStall = () =>
  layout([seed(), plot("plot"), hut("check"), barn(), stall("send")], [path("seed.out", "plot.in"), path("plot.out", "check.in"), path("check.through", "barn.in"), path("barn.out", "send.in"), path("check.out", "barn.in")]);
const crossroads = (config: J) => ({ id: "fork", type: "crossroads", pos: [6, 6], config });

function mutate(base: J, fn: (l: J) => void): J {
  const l = clone(base);
  fn(l);
  return l;
}
const node = (l: J, id: string) => l.nodes.find((n: J) => n.id === id);

export const CORPUS: CorpusCase[] = [
  // ---- valid ----
  ...STARTER_BLUEPRINTS.map((bp) => ({ name: `starter ${(bp as J).id}`, layout: bp, errors: [] })),
  { name: "solo minimal", layout: solo(), errors: [] },
  { name: "loop with max_iterations 3", layout: loop({ max_iterations: 3 }), errors: [] },
  { name: "loop with max_iterations 1", layout: loop({ max_iterations: 1 }), errors: [] },
  { name: "barn with two inputs and min_inputs 2", layout: layout([seed(), plot("a"), plot("b", "pip"), barn("barn", { min_inputs: 2 })], [path("seed.out", "a.in"), path("seed.out", "b.in"), path("a.out", "barn.in"), path("b.out", "barn.in")]), errors: [] },
  { name: "plot with read-only tools", layout: mutate(solo(), (l) => (node(l, "plot").config.tools = ["web_search", "web_fetch"])), errors: [] },
  { name: "stall with inspector upstream", layout: withStall(), errors: [] },
  {
    name: "crossroads with two different branches",
    layout: layout(
      [seed(), plot("plot"), crossroads({ mode: "rule", branches: [{ port: "a", label: "long", when: { ">": [{ var: "input.words" }, 500] } }, { port: "b", label: "short" }], default: "b" }), plot("shorten", "juniper", { piece: "Shorten it" }), barn("barn_a"), barn("barn_b")],
      [path("seed.out", "plot.in"), path("plot.out", "fork.in"), path("fork.a", "shorten.in"), path("shorten.out", "barn_a.in"), path("fork.b", "barn_b.in")],
    ),
    errors: [],
  },

  // ---- V00 schema ----
  { name: "wrong schema id", layout: { ...solo(), schema: "tilth.layout/9" }, errors: ["V00"] },
  { name: "unknown node type", layout: mutate(solo(), (l) => l.nodes.push({ id: "silo", type: "silo", config: {} })), errors: ["V00"] },

  // ---- V01 ----
  { name: "no seed shed", layout: layout([plot("plot"), barn()], [path("plot.out", "barn.in")]), errors: ["V01"] },
  { name: "two seed sheds", layout: mutate(solo(), (l) => (l.nodes.push(seed("seed2")), l.edges.push(path("seed2.out", "plot.in")))), errors: ["V01"] },

  // ---- V02 ----
  { name: "no terminal", layout: layout([seed(), plot("plot")], [path("seed.out", "plot.in")]), errors: ["V02"] },
  { name: "plot not connected to the seed", layout: mutate(solo(), (l) => (l.nodes.push(plot("lonely", "pip")), l.edges.push(path("lonely.out", "barn.in")))), errors: ["V02"] },
  { name: "dead-end plot", layout: mutate(solo(), (l) => (l.nodes.push(plot("dead", "pip")), l.edges.push(path("seed.out", "dead.in")))), errors: ["V02"] },

  // ---- V03 ----
  {
    name: "cycle made of paths (an unbounded loop)",
    layout: layout([seed(), plot("a"), plot("b", "pip"), barn()], [path("seed.out", "a.in"), path("a.out", "b.in"), path("b.out", "a.in"), path("b.out", "barn.in")]),
    errors: ["V03"],
  },

  // ---- V04 ----
  { name: "channel from a plot (loop without a gauge)", layout: mutate(loop(), (l) => (l.edges = l.edges.filter((e: J) => e.kind !== "channel")).push(channel("check.out", "maker.in"))), errors: ["V04"] },
  { name: "channel from gauge pass port", layout: mutate(loop(), (l) => (l.edges.find((e: J) => e.kind === "channel").from = "gauge.pass")), errors: ["V04"] },
  { name: "channel into an inspector", layout: mutate(loop(), (l) => (l.edges.find((e: J) => e.kind === "channel").to = "check.in")), errors: ["V04"] },
  {
    name: "channel to a node that does not dominate the gauge",
    layout: layout(
      [seed(), plot("a"), plot("b", "pip"), hut("check"), gauge("gauge"), barn()],
      [path("seed.out", "a.in"), path("seed.out", "b.in"), path("a.out", "check.in"), path("b.out", "check.refs"), path("check.out", "gauge.review"), path("check.through", "gauge.in"), path("gauge.pass", "barn.in"), channel("gauge.retry", "b.in")],
    ),
    errors: ["V04"],
  },
  { name: "retry port used as a path", layout: mutate(loop(), (l) => l.edges.push(path("gauge.retry", "barn.in"))), errors: ["V04"] },

  // ---- V05 ----
  { name: "gauge with max_iterations 0 (unbounded)", layout: loop({ max_iterations: 0 }), errors: ["V05"] },
  { name: "gauge with max_iterations 5", layout: loop({ max_iterations: 5 }), errors: ["V05"] },
  { name: "gauge with fractional iterations", layout: loop({ max_iterations: 1.5 }), errors: ["V05"] },

  // ---- V06 ----
  {
    name: "nested loops",
    layout: layout(
      [seed(), plot("outer"), plot("inner", "pip"), hut("c1"), gauge("g1"), hut("c2", { agent: "fitch" }), gauge("g2"), barn()],
      [
        path("seed.out", "outer.in"),
        path("outer.out", "inner.in"),
        path("inner.out", "c1.in"),
        path("c1.out", "g1.review"),
        path("c1.through", "g1.in"),
        channel("g1.retry", "inner.in"),
        path("g1.pass", "c2.in"),
        path("c2.out", "g2.review"),
        path("c2.through", "g2.in"),
        channel("g2.retry", "outer.in"),
        path("g2.pass", "barn.in"),
      ],
    ),
    errors: ["V06"],
  },
  {
    name: "overlapping loops",
    layout: layout(
      [seed(), plot("a"), plot("b", "pip"), hut("c1"), gauge("g1"), plot("c", "juniper"), hut("c2", { agent: "fitch" }), gauge("g2"), barn()],
      [
        path("seed.out", "a.in"),
        path("a.out", "b.in"),
        path("b.out", "c1.in"),
        path("c1.out", "g1.review"),
        path("c1.through", "g1.in"),
        channel("g1.retry", "a.in"),
        path("g1.pass", "c.in"),
        path("b.out", "c.in"),
        path("c.out", "c2.in"),
        path("c2.out", "g2.review"),
        path("c2.through", "g2.in"),
        channel("g2.retry", "b.in"),
        path("g2.pass", "barn.in"),
      ],
    ),
    errors: ["V06"],
  },

  // ---- V07 ----
  {
    name: "loop containing a Market Stall",
    layout: layout(
      [seed(), plot("maker"), stall("send"), hut("check"), gauge("gauge"), barn()],
      [path("seed.out", "maker.in"), path("maker.out", "send.in"), path("send.receipt", "check.in"), path("check.out", "gauge.review"), path("check.through", "gauge.in"), path("gauge.pass", "barn.in"), channel("gauge.retry", "maker.in")],
    ),
    errors: ["V07"],
  },
  {
    name: "loop containing a Crossroads",
    layout: layout(
      [seed(), plot("maker"), crossroads({ mode: "rule", branches: [{ port: "a", label: "a" }, { port: "b", label: "b" }], default: "a" }), hut("check"), plot("alt", "pip"), gauge("gauge"), barn()],
      [path("seed.out", "maker.in"), path("maker.out", "fork.in"), path("fork.a", "check.in"), path("fork.b", "alt.in"), path("alt.out", "check.refs"), path("check.out", "gauge.review"), path("check.through", "gauge.in"), path("gauge.pass", "barn.in"), channel("gauge.retry", "maker.in")],
    ),
    errors: ["V07"],
  },

  // ---- V08 ----
  { name: "stall with gate auto", layout: mutate(withStall(), (l) => (node(l, "send").config.gate = "auto")), errors: ["V08"] },

  // ---- V09 ----
  { name: "stall with a read tool", layout: mutate(withStall(), (l) => (node(l, "send").config.connector_tool = "web_search")), errors: ["V09"] },
  { name: "stall with an unregistered tool", layout: mutate(withStall(), (l) => (node(l, "send").config.connector_tool = "mcp__mail__send")), errors: ["V09"] },

  // ---- V10 ----
  { name: "write tool on a plot", layout: mutate(solo(), (l) => (node(l, "plot").config.tools = ["connector:write"])), errors: ["V10"] },
  { name: "Bash on a plot", layout: mutate(solo(), (l) => (node(l, "plot").config.tools = ["Bash"])), errors: ["V10"] },
  { name: "unknown tool on a barn", layout: mutate(solo(), (l) => (node(l, "barn").config.tools = ["mcp__crm__lookup"])), errors: ["V10"] },
  { name: "write tool on an inspector", layout: mutate(loop(), (l) => (node(l, "check").config.tools = ["Write"])), errors: ["V10"] },

  // ---- V11 ----
  { name: "plot without an agent", layout: mutate(solo(), (l) => delete node(l, "plot").config.agent), errors: ["V11"] },
  { name: "agent not on the roster", layout: mutate(solo(), (l) => (node(l, "plot").config.agent = "nobody")), errors: ["V11"] },
  { name: "plot with no input", layout: mutate(solo(), (l) => (l.edges = [path("plot.out", "barn.in"), path("seed.out", "barn.in")])), errors: ["V11"] },
  { name: "inspector without an angle", layout: mutate(loop(), (l) => delete node(l, "check").config.angle), errors: ["V11"] },
  { name: "gauge with a malformed condition", layout: loop({ condition: { "eval": "score > 3" } }), errors: ["V11"] },
  { name: "gauge reading an unknown variable", layout: loop({ condition: { ">=": [{ var: "review.mood" }, 4] } }), errors: ["V11"] },
  { name: "edge to a missing building", layout: mutate(solo(), (l) => l.edges.push(path("plot.out", "silo.in"))), errors: ["V11"] },
  { name: "edge into a port that does not exist", layout: mutate(solo(), (l) => (l.edges[1].to = "barn.side")), errors: ["V11"] },
  { name: "duplicate building ids", layout: mutate(solo(), (l) => l.nodes.push(plot("plot", "pip"))), errors: ["V11"] },
  { name: "piece over 2,000 characters", layout: mutate(solo(), (l) => (node(l, "plot").config.piece = "x".repeat(2001))), errors: ["V11"] },
  { name: "timeout over 900 s", layout: mutate(solo(), (l) => (node(l, "plot").config.timeout_s = 1200)), errors: ["V11"] },
  { name: "min_inputs above the barn's inputs", layout: mutate(solo(), (l) => (node(l, "barn").config.min_inputs = 3)), errors: ["V11"] },
  {
    name: "long table seat fed by a barn",
    layout: layout(
      [seed(), plot("a"), barn("pre"), { id: "table", type: "long_table", pos: [6, 6], config: {} }, barn()],
      [path("seed.out", "a.in"), path("a.out", "pre.in"), path("a.out", "table.in"), path("pre.out", "table.in"), path("table.out_1", "barn.in"), path("table.out_2", "barn.in")],
    ),
    errors: ["V11"],
  },
  { name: "long table with three rounds", layout: mutate(STARTER_BLUEPRINTS[5] as J, (l) => (node(l, "table").config.rounds = 3)), errors: ["V11"] },

  // ---- V12 ----
  {
    name: "crossroads without a default",
    layout: layout(
      [seed(), plot("plot"), crossroads({ mode: "rule", branches: [{ port: "a", label: "a" }, { port: "b", label: "b" }] }), barn("barn_a"), plot("x", "pip"), barn("barn_b")],
      [path("seed.out", "plot.in"), path("plot.out", "fork.in"), path("fork.a", "barn_a.in"), path("fork.b", "x.in"), path("x.out", "barn_b.in")],
    ),
    errors: ["V12"],
  },
  {
    name: "crossroads branch not connected",
    layout: layout(
      [seed(), plot("plot"), crossroads({ mode: "rule", branches: [{ port: "a", label: "a" }, { port: "b", label: "b" }], default: "a" }), barn()],
      [path("seed.out", "plot.in"), path("plot.out", "fork.in"), path("fork.a", "barn.in")],
    ),
    errors: ["V12"],
  },

  // ---- V13 ----
  {
    name: "too many buildings",
    layout: layout(
      [seed(), ...Array.from({ length: 24 }, (_, i) => plot(`p${i}`)), barn("barn", { min_inputs: 1 })],
      [...Array.from({ length: 24 }, (_, i) => path(i ? `p${i - 1}.out` : "seed.out", `p${i}.in`)), path("p23.out", "barn.in")],
      { limits: { max_runs: 30, max_buckets: 100 } },
    ),
    errors: ["V13"],
  },
  { name: "worst case over max_runs", layout: mutate(STARTER_BLUEPRINTS[3] as J, (l) => (l.limits.max_runs = 6)), errors: ["V13"] },
  { name: "max_runs above the hard ceiling", layout: mutate(solo(), (l) => (l.limits = { max_runs: 40 })), errors: ["V13"] },

  // ---- V14 ----
  { name: "worst-case estimate over max_buckets", layout: mutate(STARTER_BLUEPRINTS[5] as J, (l) => (l.limits.max_buckets = 2)), errors: ["V14"] },

  // ---- warnings ----
  { name: "stall without an inspector (warning)", layout: layout([seed(), plot("plot"), barn(), stall("send")], [path("seed.out", "plot.in"), path("plot.out", "barn.in"), path("barn.out", "send.in")]), errors: [], warnings: ["V15"] },
  {
    name: "five working buildings in one wave (warning)",
    layout: layout(
      [seed(), ...["a", "b", "c", "d", "e"].map((x) => plot(x)), barn("barn", { min_inputs: 1 })],
      [...["a", "b", "c", "d", "e"].flatMap((x) => [path("seed.out", `${x}.in`), path(`${x}.out`, "barn.in")])],
      { limits: { max_runs: 12, max_buckets: 60 } },
    ),
    errors: [],
    warnings: ["V17"],
  },
  {
    name: "crossroads whose branches do the same work (warning)",
    layout: layout(
      [seed(), plot("plot"), crossroads({ mode: "rule", branches: [{ port: "a", label: "a" }, { port: "b", label: "b" }], default: "a" }), plot("x", "pip", { piece: "Polish" }), plot("y", "pip", { piece: "Polish" }), barn("bx"), barn("by")],
      [path("seed.out", "plot.in"), path("plot.out", "fork.in"), path("fork.a", "x.in"), path("fork.b", "y.in"), path("x.out", "bx.in"), path("y.out", "by.in")],
    ),
    errors: [],
    warnings: ["V18"],
  },
];
