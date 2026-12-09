import { expect, test, type Page } from "@playwright/test";

/**
 * M3b end to end: the plan editor, the goal field and plain words. The server
 * runs in mock mode (no tokens). A mock check always sends a piece back once,
 * so every checked job shows a send-back.
 */

const BUILDING_NAMES = /\b(seed sheds?|plots?|barns?|inspector'?s huts?|inspectors?|rain gauges?|long tables?|crossroads|market stalls?|buckets?|blueprints?|farmhands?)\b/i;

async function fresh(page: Page) {
  await page.goto("/");
  await page.evaluate(() => localStorage.clear());
  await page.goto("/");
  await page.getByTestId("screen-plan").click();
  await expect(page.getByTestId("plan-editor")).toBeVisible();
}

/** Every piece of text a person can see or hear on the page: visible text plus labels, titles and placeholders. */
async function uiText(page: Page): Promise<string> {
  return page.evaluate(() => {
    const bits = [document.body.innerText, document.title];
    for (const el of Array.from(document.querySelectorAll("*"))) {
      for (const a of ["aria-label", "title", "placeholder", "alt"]) {
        const v = el.getAttribute(a);
        if (v) bits.push(v);
      }
      if (el instanceof HTMLOptionElement) bits.push(el.text);
    }
    return bits.join("\n");
  });
}

async function press(page: Page, testid: string, ...keys: string[]) {
  await page.getByTestId(testid).focus();
  for (const k of keys) await page.keyboard.press(k);
}

/** Picks an option in a focused select by typing the start of its text, as a keyboard user would. */
async function pick(page: Page, testid: string, text: string) {
  await page.getByTestId(testid).focus();
  await page.keyboard.type(text, { delay: 30 });
}

async function typeInto(page: Page, testid: string, text: string) {
  await page.getByTestId(testid).focus();
  await page.keyboard.press("ControlOrMeta+A");
  await page.keyboard.type(text);
}

test("keyboard only, from an empty plan: Wren researches, Tansy drafts checked by Fitch up to 2 times, the Foreman puts it together, and a mock run delivers", async ({ page }) => {
  await fresh(page);
  await press(page, "new-plan", "Enter");
  await typeInto(page, "goal", "Write this week's market newsletter");
  // Step 1: Wren researches.
  await press(page, "add-work", "Enter");
  await pick(page, "farmer-0-0", "wren");
  await typeInto(page, "step-title-0", "Research");
  await typeInto(page, "piece-0-0", "Find this week's three biggest market stories for: {{task}}");
  // Step 2: Tansy drafts, Fitch checks it.
  await press(page, "add-work", "Enter");
  await pick(page, "farmer-1-0", "tansy");
  await typeInto(page, "step-title-1", "Draft");
  await typeInto(page, "piece-1-0", "Write the newsletter from Wren's brief.");
  await press(page, "add-check-1", "Enter");
  await pick(page, "checker-1-0", "fitch");
  await typeInto(page, "angle-1-0", "facts");
  await expect(page.getByTestId("send-back-1")).toHaveValue("2");
  // Undo and redo by keyboard.
  await page.getByTestId("step-1").focus();
  await page.keyboard.press("ControlOrMeta+Z");
  await expect(page.getByTestId("angle-1-0")).toHaveValue("quality and accuracy");
  await page.keyboard.press("ControlOrMeta+Shift+Z");
  await expect(page.getByTestId("angle-1-0")).toHaveValue("facts");
  await expect(page.getByTestId("crew")).toContainText("Wren");
  await expect(page.getByTestId("crew")).toContainText("Fitch");
  await expect(page.getByTestId("readiness")).toContainText("Ready to start");
  await expect(page.locator(".handoff").first()).toContainText("hands the work to Tansy");
  await press(page, "start", "Enter");
  await expect(page.getByTestId("field")).toBeVisible();
  await expect(page.getByTestId("field")).toHaveAttribute("data-state", "harvest", { timeout: 30_000 });
  for (const a of ["wren", "tansy", "fitch", "foreman"]) await expect(page.getByTestId(`row-${a}`)).toHaveAttribute("data-stage", "ripe");
  await expect(page.getByTestId("crew-feed")).toContainText("Not yet");
  await expect(page.getByTestId("crew-feed")).toContainText("Harvest is ready");
  await press(page, "open-harvest", "Enter");
  await expect(page.getByTestId("deliverable")).toContainText("Fixed after the check");
});

test("the field: rows ripen in the order of their runs, and a send-back visibly shrinks the checked row", async ({ page, request }) => {
  await fresh(page);
  await page.getByTestId("starter-bp_relay").click();
  // Pass it along, edited into a copy: add a check on the draft.
  await page.getByTestId("add-check-1").click();
  await page.getByTestId("checker-1-0").selectOption("fitch");
  await expect(page.getByTestId("starter-note")).toContainText("copy");
  await page.getByTestId("goal").fill("Spring planting plan");
  // Record every rendered growth value of every row, from before Start so no change is missed however fast the runs are.
  await page.evaluate(() => {
    const w = window as unknown as { __log: { agent: string; growth: number; stage: string; t: number }[] };
    w.__log = [];
    const snap = () =>
      document.querySelectorAll<HTMLElement>("[data-testid^='row-'][data-growth]").forEach((el) => {
        const agent = el.dataset.testid!.slice(4);
        const growth = Number(el.dataset.growth);
        const prev = w.__log.filter((x) => x.agent === agent).pop();
        if (!prev || prev.growth !== growth) w.__log.push({ agent, growth, stage: el.dataset.stage!, t: performance.now() });
      });
    snap();
    new MutationObserver(snap).observe(document.body, { subtree: true, attributes: true, attributeFilter: ["data-growth", "data-stage"], childList: true });
  });
  await page.getByTestId("start").click();
  await expect(page.getByTestId("field")).toBeVisible();
  await expect(page.getByTestId("field")).toHaveAttribute("data-state", "harvest", { timeout: 30_000 });
  const log = await page.evaluate(() => (window as unknown as { __log: { agent: string; growth: number; stage: string; t: number }[] }).__log);
  // The checked row (Tansy) reached ripe, then shrank on the send-back, then ripened again.
  const tansy = log.filter((x) => x.agent === "tansy").map((x) => x.growth);
  const firstRipe = tansy.indexOf(1);
  expect(firstRipe, JSON.stringify(tansy)).toBeGreaterThanOrEqual(0);
  expect(Math.min(...tansy.slice(firstRipe + 1)), JSON.stringify(tansy)).toBeLessThan(1);
  expect(tansy[tansy.length - 1]).toBe(1);
  // Final ripening order on screen = order in which each farmer's last run finished.
  const ripeAt = (a: string) => log.filter((x) => x.agent === a && x.stage === "ripe").pop()!.t;
  const shown = ["wren", "tansy", "fitch", "juniper"].sort((a, b) => ripeAt(a) - ripeAt(b));
  const jobs = (await (await request.get("/api/jobs")).json()) as { id: string }[];
  const job = (await (await request.get(`/api/jobs/${jobs[0]!.id}`)).json()) as { nodeRuns: { agent: string | null; status: string; finishedAt: string | null }[] };
  const lastFinish = (a: string) => job.nodeRuns.filter((r) => r.agent === a && r.status === "succeeded").map((r) => r.finishedAt!).sort().pop()!;
  const real = ["wren", "tansy", "fitch", "juniper"].sort((a, b) => (lastFinish(a) < lastFinish(b) ? -1 : 1));
  expect(shown).toEqual(real);
});

test("no building name appears anywhere in the UI", async ({ page }) => {
  await fresh(page);
  const seen: string[] = [];
  const scan = async (where: string) => {
    const text = await uiText(page);
    const m = BUILDING_NAMES.exec(text);
    if (m) seen.push(`${where}: "${m[0]}" in …${text.slice(Math.max(0, m.index - 60), m.index + 60).replace(/\n/g, " ")}…`);
  };
  await scan("empty plan");
  for (const id of ["bp_solo", "bp_split_merge", "bp_relay", "bp_maker_checkers", "bp_bake_off", "bp_huddle"]) {
    await page.getByTestId(`starter-${id}`).click();
    await page.locator("details").evaluateAll((ds) => ds.forEach((d) => ((d as HTMLDetailsElement).open = true)));
    await scan(id);
  }
  await page.getByTestId("practice-run").click();
  await page.getByTestId("practice-go").click();
  await expect(page.getByTestId("practice-outcome")).toBeVisible({ timeout: 20_000 });
  await scan("practice run");
  await page.getByTestId("practice-close").click();
  await page.getByTestId("goal").fill("Compare three ways to rotate crops");
  await page.getByTestId("start").click();
  await page.waitForTimeout(700);
  await scan("watch, working");
  await expect(page.getByTestId("field")).toHaveAttribute("data-state", "harvest", { timeout: 30_000 });
  await scan("watch, harvest");
  await page.getByTestId("open-harvest").click();
  await scan("results");
  await page.getByTestId("tab-details").click();
  await scan("behind the scenes");
  // A broken plan's problems are plain too.
  await page.getByTestId("screen-plan").click();
  await page.getByTestId("new-plan").click();
  await page.getByTestId("add-work").click();
  await page.getByTestId("add-talk").click();
  await scan("plan with problems");
  await expect(page.getByTestId("readiness")).toContainText("Step 1: pick who does this.");
  expect(seen).toEqual([]);
});

test("saved plans: save, open, edit a starter into a copy, remove", async ({ page }) => {
  await fresh(page);
  await page.getByTestId("starter-bp_bake_off").click();
  await page.getByTestId("together-mode").selectOption("merge");
  await expect(page.getByTestId("starter-note")).toContainText('"Try three ways (copy)"');
  await page.keyboard.press("ControlOrMeta+S");
  await expect(page.getByTestId("saved-plans")).toContainText("Try three ways (copy)");
  // Open the starter again: unchanged.
  await page.getByTestId("starter-bp_bake_off").click();
  await expect(page.getByTestId("together-mode")).toHaveValue("pick_or_blend");
  // Open the copy: changed.
  await page.getByTestId("saved-bp_bake_off_copy").click();
  await expect(page.getByTestId("together-mode")).toHaveValue("merge");
  await page.getByRole("button", { name: "Remove Try three ways (copy)" }).click();
  await expect(page.getByTestId("saved-plans")).not.toContainText("Try three ways (copy)");
});

test("a first-time user's plan from in-app hints: two farmers side by side, talk it over, a checked edit, put it together", async ({ page }) => {
  // The timed version of this needs a person (TIL-199); this checks the path the hints describe works end to end.
  await fresh(page);
  await page.getByTestId("new-plan").click();
  await page.getByTestId("goal").fill("Should we switch to no-till this season?");
  await page.getByTestId("add-work").click();
  await page.getByTestId("farmer-0-0").selectOption("wren");
  await page.getByTestId("add-farmer-0").click();
  await page.getByTestId("farmer-0-1").selectOption("pip");
  await page.getByTestId("add-talk").click();
  await page.getByTestId("add-work").click();
  await page.getByTestId("farmer-2-0").selectOption("juniper");
  await page.getByTestId("add-check-2").click();
  await page.getByTestId("checker-2-0").selectOption("fitch");
  await expect(page.getByTestId("readiness")).toContainText("Ready to start");
  await page.getByTestId("start").click();
  await expect(page.getByTestId("field")).toHaveAttribute("data-state", "harvest", { timeout: 30_000 });
  await expect(page.getByTestId("crew-feed")).toContainText("Sending it back");
});
