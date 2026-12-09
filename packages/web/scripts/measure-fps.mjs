// Spike 4 measurement: serve the built app, open it in Chromium, click the
// barn, and sample the frame rate for 10 seconds.
//   pnpm --filter @tilth/web build && pnpm --filter @tilth/web spike:fps [--headed]
// Uses whichever Playwright is installed (not a project dependency).
import { spawn } from "node:child_process";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { chromium } = require("playwright");
const headed = process.argv.includes("--headed");
const server = spawn("pnpm", ["exec", "vite", "preview", "--port", "4747", "--strictPort"], { stdio: "pipe" });
await new Promise((r) => server.stdout.on("data", (d) => /localhost|127\.0\.0\.1/.test(String(d)) && r()));
const browser = await chromium.launch({ headless: !headed });
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
  await page.goto("http://127.0.0.1:4747/");
  await page.waitForFunction(() => (window.__tilth?.frames ?? 0) > 30, null, { timeout: 30000 });
  const renderer = await page.evaluate(() => {
    const c = document.createElement("canvas").getContext("webgl2");
    const ext = c?.getExtension("WEBGL_debug_renderer_info");
    return ext ? c.getParameter(ext.UNMASKED_RENDERER_WEBGL) : "unknown";
  });
  // Click the centre of the screen: the barn sits on the centre tile.
  await page.mouse.click(640, 360);
  await page.waitForTimeout(300);
  const afterClick = await page.evaluate(() => window.__tilth);
  const samples = [];
  for (let i = 0; i < 10; i++) {
    await page.waitForTimeout(1000);
    samples.push(await page.evaluate(() => window.__tilth.fps));
  }
  samples.sort((a, b) => a - b);
  const median = samples[Math.floor(samples.length / 2)];
  await page.screenshot({ path: process.env.SHOT ?? "spike4.png" });
  console.log(JSON.stringify({ renderer, headed, clickRegistered: afterClick.clicks === 1 && afterClick.selected, fpsMin: +samples[0].toFixed(1), fpsMedian: +median.toFixed(1), fpsMax: +samples.at(-1).toFixed(1) }, null, 2));
} finally {
  await browser.close();
  server.kill();
}
