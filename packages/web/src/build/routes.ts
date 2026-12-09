/**
 * Auto-routed paths (design §5.1: "the path auto-routes and reroutes when
 * buildings move"). A path is an elbow: across, down or up, across. A channel
 * runs along the bottom edge of its loop body and comes back up into its
 * target (§7.5), so it never crosses the buildings it loops over.
 */
import { forwardReach, splitRef, type Layout } from "@tilth/shared";

export type Pt = [number, number];

export interface RoutedEdge {
  index: number;
  fromNode: string;
  toNode: string;
  kind: "path" | "channel";
  points: Pt[];
}

/** Nodes on a forward path from `target` to `gauge`: the loop body. */
function loopBody(l: Layout, target: string, gauge: string): string[] {
  const down = forwardReach(l, target);
  return l.nodes.filter((n) => down.has(n.id) && forwardReach(l, n.id).has(gauge)).map((n) => n.id);
}

export function routePath(a: Pt, b: Pt): Pt[] {
  if (a[0] === b[0] || a[1] === b[1]) return [a, b];
  const mx = a[0] + (b[0] - a[0]) / 2;
  return [a, [mx, a[1]], [mx, b[1]], b];
}

export function routeChannel(gauge: Pt, target: Pt, bottom: number): Pt[] {
  return [gauge, [gauge[0], bottom], [target[0], bottom], target];
}

export function routeEdges(l: Layout): RoutedEdge[] {
  const pos = new Map(l.nodes.map((n) => [n.id, [n.pos[0], n.pos[1]] as Pt]));
  const out: RoutedEdge[] = [];
  l.edges.forEach((e, index) => {
    const f = splitRef(e.from).node;
    const t = splitRef(e.to).node;
    const a = pos.get(f);
    const b = pos.get(t);
    if (!a || !b) return;
    if (e.kind === "channel") {
      const body = loopBody(l, t, f);
      const lowest = Math.max(a[1], b[1], ...body.map((id) => pos.get(id)?.[1] ?? 0));
      out.push({ index, fromNode: f, toNode: t, kind: "channel", points: routeChannel(a, b, Math.min(l.grid.h - 0.5, lowest + 1)) });
    } else out.push({ index, fromNode: f, toNode: t, kind: "path", points: routePath(a, b) });
  });
  return out;
}
