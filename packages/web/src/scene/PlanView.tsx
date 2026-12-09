import type { NodeType } from "@tilth/shared";
import { FIXED, FIXED_LABELS, TYPE_LABELS, type FarmView, type FixedPlace, type NodeLook } from "../farm-state.ts";
import type { SceneEdit } from "./FarmScene.tsx";
import { GRID_H, GRID_W } from "./grid.ts";

/**
 * Plan view (design §5.3): the same farm as flat boxes and arrows, no
 * animation, plus a table of the buildings. It is the default in work mode
 * and the accessible fallback; in Build mode it edits exactly like the farm.
 */

const T = 48;
const FILL: Record<NodeType, string> = {
  seed_shed: "#e2cfa6",
  plot: "#c9ab86",
  barn: "#e3a497",
  inspector_hut: "#c7bce0",
  crossroads: "#d0d0d0",
  rain_gauge: "#b8d6ec",
  long_table: "#e0c49c",
  market_stall: "#f0c99a",
};
const SHORT: Record<NodeType, string> = { seed_shed: "Seed", plot: "Plot", barn: "Barn", inspector_hut: "Hut", crossroads: "Cross", rain_gauge: "Gauge", long_table: "Table", market_stall: "Stall" };
const LOOK_STROKE: Record<NodeLook, string> = { idle: "#6b5d45", running: "#2c8be0", done: "#4fb03a", failed: "#d0402c", skipped: "#9a9a9a" };

const cx = (x: number) => x * T + T / 2;

export function PlanView({ view, edit, waves }: { view: FarmView; edit?: SceneEdit; waves?: Record<string, number> }) {
  const tileAt = (e: React.PointerEvent<SVGSVGElement>): [number, number] | null => {
    const m = e.currentTarget.getScreenCTM();
    if (!m) return null;
    const p = new DOMPoint(e.clientX, e.clientY).matrixTransform(m.inverse());
    const x = Math.floor(p.x / T);
    const y = Math.floor(p.y / T);
    return x >= 0 && y >= 0 && x < GRID_W && y < GRID_H ? [x, y] : null;
  };
  const on = (fn: ((at: [number, number]) => void) | undefined) =>
    fn
      ? (e: React.PointerEvent<SVGSVGElement>) => {
          const t = tileAt(e);
          if (t) fn(t);
        }
      : undefined;
  const stop = (fn: (id: string) => void, id: string) => (e: React.PointerEvent) => {
    e.stopPropagation();
    if (e.type === "pointerdown") e.preventDefault(); // no text selection, no native drag
    fn(id);
  };
  const fixed = Object.keys(FIXED) as FixedPlace[];
  return (
    <div className="planview" data-testid="planview">
      <svg
        viewBox={`0 0 ${GRID_W * T} ${GRID_H * T}`}
        preserveAspectRatio="xMidYMid meet"
        role="img"
        aria-label="Plan view of the farm"
        onPointerDown={on(edit?.onTileDown)}
        onPointerUp={on(edit?.onTileUp)}
        onPointerMove={on(edit?.onTileHover)}
      >
        <defs>
          <marker id="arrow-path" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="12" markerHeight="12" markerUnits="userSpaceOnUse" orient="auto-start-reverse">
            <path d="M0,0 L10,5 L0,10 z" fill="#8a6a3c" />
          </marker>
          <marker id="arrow-channel" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="12" markerHeight="12" markerUnits="userSpaceOnUse" orient="auto-start-reverse">
            <path d="M0,0 L10,5 L0,10 z" fill="#3a7fb4" />
          </marker>
        </defs>
        {Array.from({ length: GRID_W * GRID_H }, (_, i) => {
          const x = i % GRID_W;
          const y = Math.floor(i / GRID_W);
          return <rect key={i} x={x * T} y={y * T} width={T} height={T} fill={(x + y) % 2 ? "#eef3e6" : "#e6eedb"} />;
        })}
        {fixed.map((p) => (
          <g key={p}>
            <rect x={FIXED[p][0] * T + 4} y={FIXED[p][1] * T + 4} width={T - 8} height={T - 8} rx={4} fill="#d9d4c7" stroke="#a49c88" />
            <text x={cx(FIXED[p][0])} y={FIXED[p][1] * T - 2} className="plan-label muted">
              {FIXED_LABELS[p]}
            </text>
          </g>
        ))}
        {view.edges.map((e) => {
          // Stop short of the target box so the arrowhead shows.
          const pts = e.points.map(([x, y]) => [cx(x), cx(y)] as [number, number]);
          const [px, py] = pts[pts.length - 2]!;
          const [tx, ty] = pts[pts.length - 1]!;
          const len = Math.hypot(tx - px, ty - py) || 1;
          pts[pts.length - 1] = [tx - ((tx - px) / len) * (T / 2 - 2), ty - ((ty - py) / len) * (T / 2 - 2)];
          return (
            <polyline
              key={`${e.index}`}
              points={pts.map((p) => p.join(",")).join(" ")}
              fill="none"
              stroke={e.kind === "channel" ? "#3a7fb4" : "#8a6a3c"}
              strokeWidth={e.kind === "channel" ? 3 : 4}
              strokeDasharray={e.kind === "channel" ? "8 5" : undefined}
              markerEnd={`url(#arrow-${e.kind})`}
              data-testid={`edge-${e.index}`}
            />
          );
        })}
        {edit && (
          <rect
            x={edit.cursor[0] * T + 1}
            y={edit.cursor[1] * T + 1}
            width={T - 2}
            height={T - 2}
            fill="none"
            stroke={edit.connectFrom ? "#2c8be0" : "#e0a800"}
            strokeWidth={3}
            rx={6}
            data-testid="plan-cursor"
          />
        )}
        {edit?.ghost && <rect x={edit.ghost.at[0] * T + 6} y={edit.ghost.at[1] * T + 6} width={T - 12} height={T - 12} rx={5} fill={FILL[edit.ghost.type]} opacity={0.5} />}
        {view.nodes.map((n) => {
          const mark = edit?.marks[n.id];
          const glow = edit?.targets.has(n.id);
          return (
            <g key={n.id} data-testid={`plan-node-${n.id}`} onPointerDown={edit ? stop(edit.onNodeDown, n.id) : undefined} onPointerUp={edit ? stop(edit.onNodeUp, n.id) : undefined}>
              <rect
                x={n.at[0] * T + 5}
                y={n.at[1] * T + 5}
                width={T - 10}
                height={T - 10}
                rx={5}
                fill={FILL[n.type]}
                stroke={glow ? "#4fb03a" : LOOK_STROKE[n.look]}
                strokeWidth={glow ? 4 : n.look === "idle" ? 1.5 : 3}
              />
              <text x={cx(n.at[0])} y={n.at[1] * T + T / 2 + 4} className="plan-type">
                {SHORT[n.type]}
              </text>
              <text x={cx(n.at[0])} y={n.at[1] * T + T + 11} className="plan-label">
                {n.label}
              </text>
              {mark && (
                <g>
                  <circle cx={n.at[0] * T + 8} cy={n.at[1] * T + 8} r={8} fill={mark === "error" ? "#d0402c" : "#e0a020"} />
                  <text x={n.at[0] * T + 8} y={n.at[1] * T + 12} className="plan-mark">
                    !
                  </text>
                </g>
              )}
              {edit && (
                <circle
                  cx={n.at[0] * T + T - 4}
                  cy={cx(n.at[1])}
                  r={6}
                  fill={edit.connectFrom === n.id ? "#2c8be0" : "#fffaf0"}
                  stroke="#6b5d45"
                  className="plan-port"
                  data-testid={`port-${n.id}`}
                  onPointerDown={stop(edit.onPortDown, n.id)}
                />
              )}
            </g>
          );
        })}
      </svg>
      <table className="runs plan-table">
        <thead>
          <tr>
            <th>Building</th>
            <th>Kind</th>
            {waves && <th>Wave</th>}
            <th>Status</th>
          </tr>
        </thead>
        <tbody>
          {[...view.nodes]
            .sort((a, b) => (waves?.[a.id] ?? 0) - (waves?.[b.id] ?? 0) || a.at[1] - b.at[1])
            .map((n) => (
              <tr key={n.id}>
                <td>{n.label}</td>
                <td>{TYPE_LABELS[n.type]}</td>
                {waves && <td>{waves[n.id] ?? "–"}</td>}
                <td>{edit?.marks[n.id] === "error" ? "problem" : edit?.marks[n.id] === "warning" ? "warning" : n.look === "idle" ? "" : n.look}</td>
              </tr>
            ))}
        </tbody>
      </table>
    </div>
  );
}
