import { describe, expect, it } from "vitest";
import { GRID_H, GRID_W, fitZoom, isoCameraPosition, tileToWorld, worldToTile } from "../src/scene/grid.ts";

describe("grid maths", () => {
  it("round-trips every tile", () => {
    for (let y = 0; y < GRID_H; y++)
      for (let x = 0; x < GRID_W; x++) {
        const [wx, , wz] = tileToWorld(x, y);
        expect(worldToTile(wx, wz)).toEqual([x, y]);
      }
  });
  it("is centred on the origin and rejects points outside", () => {
    const a = tileToWorld(0, 0);
    const b = tileToWorld(GRID_W - 1, GRID_H - 1);
    expect(a[0] + b[0]).toBeCloseTo(0);
    expect(a[2] + b[2]).toBeCloseTo(0);
    expect(worldToTile(100, 0)).toBeNull();
  });
  it("puts the camera at the isometric angle", () => {
    const [x, y, z] = isoCameraPosition(30);
    expect(x).toBeCloseTo(z);
    expect(Math.atan2(y, Math.hypot(x, z))).toBeCloseTo(Math.atan(1 / Math.SQRT2));
    expect(Math.hypot(x, y, z)).toBeCloseTo(30);
  });
  it("zooms to fit", () => {
    expect(fitZoom(1280, 720)).toBeGreaterThan(fitZoom(640, 360));
  });
});

import { routeChannel, routeEdges, routePath } from "../src/build/routes.ts";
import { starterBlueprint, parseLayout, type Layout } from "@tilth/shared";

describe("auto-routed paths", () => {
  it("elbows a path and keeps straight ones straight", () => {
    expect(routePath([1, 6], [4, 6])).toEqual([[1, 6], [4, 6]]);
    expect(routePath([1, 6], [5, 2])).toEqual([[1, 6], [3, 6], [3, 2], [5, 2]]);
  });
  it("runs a channel under its loop body", () => {
    expect(routeChannel([10, 6], [4, 6], 9)).toEqual([[10, 6], [10, 9], [4, 9], [4, 6]]);
    const mc = (parseLayout(starterBlueprint("bp_maker_checkers")) as { layout: Layout }).layout;
    const ch = routeEdges(mc).find((e) => e.kind === "channel")!;
    // The Fact check sits lowest in the loop body (row 8), so the channel runs along row 9.
    expect(ch.points[1]![1]).toBe(9);
    expect(ch.points.at(-1)).toEqual([4, 6]);
  });
});
