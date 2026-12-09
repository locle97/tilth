/** Pure grid maths for the farm scene; shared by rendering and tests. */

export const GRID_W = 16;
export const GRID_H = 12;
export const TILE = 1;

/** World position of the centre of tile (x, y). The grid is centred on the origin, y grows "down" the screen (+z). */
export function tileToWorld(x: number, y: number, w = GRID_W, h = GRID_H): [number, number, number] {
  return [(x - (w - 1) / 2) * TILE, 0, (y - (h - 1) / 2) * TILE];
}

/** Inverse of tileToWorld, for picking: null when outside the grid. */
export function worldToTile(wx: number, wz: number, w = GRID_W, h = GRID_H): [number, number] | null {
  const x = Math.round(wx / TILE + (w - 1) / 2);
  const y = Math.round(wz / TILE + (h - 1) / 2);
  if (x < 0 || y < 0 || x >= w || y >= h) return null;
  return [x, y];
}

/** Classic isometric camera: 45° around the vertical axis, about 35.26° down (arctan(1/√2)). */
export function isoCameraPosition(distance = 30): [number, number, number] {
  const elevation = Math.atan(1 / Math.SQRT2);
  const r = distance * Math.cos(elevation);
  return [r * Math.SQRT1_2, distance * Math.sin(elevation), r * Math.SQRT1_2];
}

/** Orthographic zoom that fits the whole grid in a viewport of the given size (pixels per world unit). */
export function fitZoom(viewW: number, viewH: number, w = GRID_W, h = GRID_H): number {
  // The grid's diagonal footprint on screen in an isometric view is about (w + h) / √2 wide and (w + h) / (2√2)·√... tall;
  // a 10% margin keeps the edges off the frame.
  const spanX = (w + h) * Math.SQRT1_2;
  const spanY = (w + h) * Math.SQRT1_2 * 0.6;
  return Math.max(1, Math.min(viewW / spanX, viewH / spanY) * 0.9);
}
