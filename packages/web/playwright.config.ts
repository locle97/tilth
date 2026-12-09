import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defineConfig } from "@playwright/test";

/**
 * The plan editor and watch view suite (M3b, TIL-199). It runs the real server in
 * mock mode (no tokens) on a throwaway Brain, against the built web app:
 * `pnpm --filter @tilth/web e2e`.
 */
const dir = mkdtempSync(join(tmpdir(), "tilth-e2e-"));
const port = Number(process.env.TILTH_E2E_PORT ?? 4799);

export default defineConfig({
  testDir: "e2e",
  testMatch: /.*\.e2e\.ts$/,
  timeout: 60_000,
  fullyParallel: false,
  workers: 1,
  reporter: process.env.CI ? [["list"], ["github"]] : "list",
  use: {
    baseURL: `http://127.0.0.1:${port}`,
    viewport: { width: 1440, height: 900 },
    trace: "off",
    launchOptions: { args: ["--use-gl=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"] },
  },
  webServer: {
    command: `pnpm --filter @tilth/server start --mock --brain "${join(dir, "Brain")}" --data "${join(dir, "data")}" --port ${port}`,
    url: `http://127.0.0.1:${port}/api/health`,
    reuseExistingServer: false,
    timeout: 60_000,
    env: { TILTH_MOCK_DELAY_MS: "300" },
  },
});
