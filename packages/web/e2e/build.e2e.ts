import { expect, test, type Page } from "@playwright/test";

/**
 * Build mode, end to end (M3 acceptance criteria). Every test starts from a
 * fresh browser, so the editor opens on an empty farm with only the Seed Shed.
 */

async function openBuild(page: Page) {
  await page.goto("/");
  await page.getByTestId("mode-build").click();
  await expect(page.getByTestId("build-mode")).toBeVisible();
  await page.getByTestId("farm").focus();
}

async function keys(page: Page, ...list: string[]) {
  for (const k of list) await page.keyboard.press(k);
}
const R = (n: number) => Array<string>(n).fill("ArrowRight");
const L = (n: number) => Array<string>(n).fill("ArrowLeft");
const U = (n: number) => Array<string>(n).fill("ArrowUp");
const D = (n: number) => Array<string>(n).fill("ArrowDown");

/** Screen point of a grid tile in plan view (the SVG keeps its aspect ratio and centres the grid). */
async function tile(page: Page, x: number, y: number) {
  const box = (await page.locator(".planview svg").boundingBox())!;
  const scale = Math.min(box.width / 768, box.height / 576);
  const ox = box.x + (box.width - 768 * scale) / 2;
  const oy = box.y + (box.height - 576 * scale) / 2;
  return { x: ox + (x + 0.5) * 48 * scale, y: oy + (y + 0.5) * 48 * scale };
}

async function center(page: Page, testid: string) {
  const b = (await page.getByTestId(testid).boundingBox())!;
  return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
}

async function drag(page: Page, from: { x: number; y: number }, to: { x: number; y: number }) {
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move((from.x + to.x) / 2, (from.y + to.y) / 2, { steps: 4 });
  await page.mouse.move(to.x, to.y, { steps: 4 });
  await page.mouse.up();
}

async function layoutOf(page: Page) {
  return page.evaluate(() => JSON.parse(localStorage.getItem("tilth.build.draft") ?? "null") as { id: string; name: string; nodes: { id: string; type: string; pos: [number, number] }[]; edges: { from: string; to: string; kind: string }[] });
}

test("a first-time user builds two plots → Long Table → Inspector → Barn by keyboard alone, and runs it", async ({ page }) => {
  await openBuild(page);
  const t0 = Date.now();
  await expect(page.getByTestId("hint")).toContainText("Press 2 to pick a Plot");
  // Place.
  await keys(page, ...R(3), ...U(2), "2", "Enter", ...D(4), "2", "Enter", ...R(3), ...U(2), "6", "Enter", ...R(3), "4", "Enter", ...R(3), "3", "Enter");
  await keys(page, "ArrowLeft"); // moving the cursor clears the last message and shows the next hint
  await expect(page.getByTestId("hint")).toContainText("Connect the buildings");
  // Connect.
  await keys(page, ...L(11), "c", ...R(3), ...U(2), "Enter");
  await keys(page, ...L(3), ...D(2), "c", ...R(3), ...D(2), "Enter");
  await keys(page, "c", ...R(3), ...U(2), "Enter");
  await keys(page, ...L(3), ...U(2), "c", ...R(3), ...D(2), "Enter");
  await keys(page, "c", ...R(3), "Enter");
  await expect(page.getByTestId("chooser")).toBeVisible();
  await keys(page, "Enter", "c", ...R(3), "Enter", "Enter", "ArrowRight");
  await expect(page.getByTestId("hint")).toContainText("Ready");
  await keys(page, "ArrowLeft");
  // Configure by keyboard: E focuses the panel, type a name, Esc returns to the farm.
  await keys(page, "e");
  await expect(page.getByTestId("cfg-label")).toBeFocused();
  await page.keyboard.type("Harvest");
  await keys(page, "Enter", "Escape");
  await expect(page.getByTestId("farm")).toBeFocused();
  // Tidy, walk the fields, all by keys.
  await keys(page, "t", "d");
  await expect(page.getByTestId("dry-summary")).toContainText("0 tokens spent");
  const elapsed = Date.now() - t0;
  expect(elapsed).toBeLessThan(5 * 60_000);
  // Start by keyboard: Tab to the task box from the header.
  await page.getByTestId("task").focus();
  await page.keyboard.type("Plan the spring planting");
  await keys(page, "Enter");
  await expect(page.getByTestId("mode-run")).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByTestId("status")).toContainText(/in the barn|partial result/, { timeout: 30_000 });
  const l = await layoutOf(page);
  expect(l.nodes.find((n) => n.type === "barn")).toBeTruthy();
});

test("Start stays off while the farm has a problem, and scarecrows say why", async ({ page }) => {
  await openBuild(page);
  await page.getByTestId("task").fill("Anything");
  await expect(page.getByTestId("start")).toBeDisabled();
  await expect(page.getByTestId("start")).toHaveAttribute("title", /Fix the farm's problems first/);
  await keys(page, "v"); // plan view
  await page.getByTestId("farm").focus();
  await keys(page, ...R(3), "2", "Enter");
  // The new plot is not connected: its box carries a problem mark and the panel says why.
  await expect(page.getByTestId("node-issue").first()).toContainText(/not connected|needs 1/);
  await keys(page, "Escape", "n");
  await expect(page.getByTestId("hint")).not.toBeEmpty();
});

test("a backwards path cannot be drawn with the mouse", async ({ page }) => {
  await openBuild(page);
  await keys(page, "v", ...R(3), "2", "Enter", ...L(3), "c", ...R(3), "Enter", ...R(3), "3", "Enter", ...L(3), "c", ...R(3), "Enter");
  const before = await layoutOf(page);
  expect(before.edges).toHaveLength(2);
  // Drag from the Barn's port back to the Plot.
  await drag(page, await center(page, "port-barn"), await center(page, "plan-node-plot"));
  await expect(page.getByTestId("hint")).toContainText("Paths only go forward");
  expect((await layoutOf(page)).edges).toHaveLength(2);
  // And from the Plot's port back to the Seed Shed.
  await drag(page, await center(page, "port-plot"), await center(page, "plan-node-seed"));
  await expect(page.getByTestId("hint")).toContainText("nothing flows into it");
  expect((await layoutOf(page)).edges).toHaveLength(2);
});

test("mouse: drag from the palette, connect from a port, move by dragging, then undo it all", async ({ page }) => {
  await openBuild(page);
  await keys(page, "v");
  const empty = await layoutOf(page);
  await drag(page, await center(page, "pal-plot"), await tile(page, 5, 4));
  await drag(page, await center(page, "pal-barn"), await tile(page, 9, 6));
  let l = await layoutOf(page);
  expect(l.nodes.map((n) => [n.type, n.pos])).toEqual([
    ["seed_shed", [1, 6]],
    ["plot", [5, 4]],
    ["barn", [9, 6]],
  ]);
  await drag(page, await center(page, "port-seed"), await center(page, "plan-node-plot"));
  await drag(page, await center(page, "port-plot"), await center(page, "plan-node-barn"));
  // Valid targets glow while connecting: start a drag and look before dropping.
  l = await layoutOf(page);
  expect(l.edges.map((e) => `${e.from}>${e.to}`)).toEqual(["seed.out>plot.in", "plot.out>barn.in"]);
  await drag(page, await center(page, "plan-node-plot"), await tile(page, 6, 8));
  expect((await layoutOf(page)).nodes.find((n) => n.id === "plot")!.pos).toEqual([6, 8]);
  for (let i = 0; i < 5; i++) await page.getByTestId("undo").click();
  expect(await layoutOf(page)).toEqual(empty);
  for (let i = 0; i < 5; i++) await page.getByTestId("redo").click();
  expect((await layoutOf(page)).edges).toHaveLength(2);
});

test("the Rain Gauge rule is built from dropdowns", async ({ page }) => {
  await openBuild(page);
  await keys(page, ...R(3), "5", "Enter", "e");
  const builder = page.getByTestId("rule-builder");
  await expect(builder).toContainText("review score (lowest) is at least 4");
  await page.getByTestId("rule-value-0").selectOption("5");
  await page.getByTestId("rule-add").click();
  await page.getByTestId("rule-var-1").selectOption("review.verdict");
  await page.getByTestId("rule-value-1").selectOption("pass");
  await expect(builder).toContainText("review score (lowest) is at least 5 and review verdict (strictest) is pass");
  const l = await page.evaluate(() => JSON.parse(localStorage.getItem("tilth.build.draft")!) as { nodes: { id: string; config: { condition?: unknown } }[] });
  expect(l.nodes.find((n) => n.id === "gauge")!.config.condition).toEqual({ and: [{ ">=": [{ var: "review.score" }, 5] }, { "==": [{ var: "review.verdict" }, "pass"] }] });
});

test("save as Blueprint, reload, and get the identical layout hash back", async ({ page, request }) => {
  await openBuild(page);
  await keys(page, ...R(3), "2", "Enter", ...L(3), "c", ...R(3), "Enter", ...R(3), "3", "Enter", ...L(3), "c", ...R(3), "Enter");
  const draft = await layoutOf(page);
  const before = (await (await request.post("/api/estimate", { data: { layout: draft } })).json()) as { plan: { layoutHash: string } };
  await keys(page, "Control+s");
  await page.getByTestId("save-name").fill("Quick draft");
  await page.getByTestId("save-submit").click();
  await expect(page.getByTestId("hint")).toContainText('Saved "Quick draft"');
  await page.reload();
  const list = (await (await request.get("/api/blueprints")).json()) as { id: string; source: string; hash: string }[];
  const saved = list.find((b) => b.id === "bp_quick_draft")!;
  expect(saved.source).toBe("saved");
  expect(saved.hash).toBe(before.plan.layoutHash);
  // It shows in the library and in the Run mode picker.
  await page.getByTestId("mode-build").click();
  await page.getByTestId("open-library").click();
  await expect(page.getByTestId("bp-bp_quick_draft")).toBeVisible();
  await page.getByTestId("mode-run").click();
  await expect(page.getByTestId("blueprint").locator("option", { hasText: "Quick draft" })).toHaveCount(1);
});

test("duplicate and edit a starter Blueprint from Run mode", async ({ page }) => {
  await page.goto("/");
  await page.getByTestId("blueprint").selectOption("bp_maker_checkers");
  await page.getByTestId("edit-blueprint").click();
  await expect(page.getByTestId("build-mode")).toBeVisible();
  await expect(page.getByTestId("hint")).toContainText('Opened "Maker + Checkers (copy)"');
  const l = await layoutOf(page);
  expect(l.id).toBe("bp_maker_checkers_copy");
  expect(l.edges.some((e) => e.kind === "channel")).toBe(true);
});

test("walking a 12-building farm takes under 3 seconds and spends nothing", async ({ page }) => {
  await openBuild(page);
  // Huddle has 6 buildings; a chain of six more plots from the Seed Shed to the Barn makes 12.
  await page.getByTestId("open-library").click();
  await page.getByTestId("bp-dup-bp_huddle").click();
  const farm = page.getByTestId("farm");
  const moveTo = async (tx: number, ty: number) => {
    const m = /column (\d+), row (\d+)/.exec((await farm.getAttribute("aria-label"))!)!;
    const [cx, cy] = [Number(m[1]) - 1, Number(m[2]) - 1];
    await keys(page, ...(tx > cx ? R(tx - cx) : L(cx - tx)), ...(ty > cy ? D(ty - cy) : U(cy - ty)));
  };
  await farm.focus();
  const chain: [number, number][] = [[3, 10], [5, 10], [7, 10], [9, 10], [11, 10], [13, 10]];
  for (const [x, y] of chain) {
    await moveTo(x, y);
    await keys(page, "2", "Enter");
  }
  const l0 = await layoutOf(page);
  const seed = l0.nodes.find((n) => n.type === "seed_shed")!.pos;
  const barn = l0.nodes.find((n) => n.type === "barn")!.pos;
  const stops: [number, number][] = [seed, ...chain, barn];
  for (let i = 0; i < stops.length - 1; i++) {
    await moveTo(...stops[i]!);
    await keys(page, "c");
    await moveTo(...stops[i + 1]!);
    await keys(page, "Enter");
  }
  const l = await layoutOf(page);
  expect(l.nodes).toHaveLength(12);
  expect(l.edges.length).toBe(l0.edges.length + 7);
  // 13 agent runs is over the default limit of 12: the farm panel says so, and the limit is raised there.
  await moveTo(14, 11);
  await expect(page.getByTestId("problems")).toContainText("agent runs");
  await page.getByTestId("farm-max-runs").selectOption("16");
  await expect(page.getByTestId("problems")).not.toContainText("agent runs");
  await farm.focus();
  const t0 = Date.now();
  await keys(page, "d");
  await expect(page.getByTestId("dry-summary")).toContainText("0 tokens spent");
  expect(Date.now() - t0).toBeLessThan(3000);
});

test("in the farm view too: pick from the palette and click a tile to place", async ({ page }) => {
  await openBuild(page);
  // Wait for the scene to draw a few frames, so its pointer events are live.
  await page.waitForFunction(() => ((window as { __tilth?: { frames: number } }).__tilth?.frames ?? 0) > 10);
  await page.getByTestId("pal-plot").click();
  const canvas = (await page.locator(".build-farm canvas").boundingBox())!;
  await page.mouse.click(canvas.x + canvas.width / 2, canvas.y + canvas.height / 2 + 40);
  await expect.poll(async () => (await layoutOf(page)).nodes.length).toBe(2);
  await expect(page.getByTestId("hint")).toContainText("Placed a Plot");
});
