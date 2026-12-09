/**
 * Starts the farm: `pnpm start` (builds the web app first) or `pnpm dev`.
 *
 *   --brain <dir>   Brain folder (default TILTH_BRAIN or ~/Tilth/Brain)
 *   --data <dir>    where tilth.db lives (default TILTH_DATA or ~/.tilth)
 *   --port <n>      default 4747 (TILTH_PORT)
 *   --mock          no CLI, no tokens: canned pieces (TILTH_MOCK=1)
 *   --claude <cmd>  path to the Claude Code CLI
 *   TILTH_MOCK_DELAY_MS  how long each mock run takes (default 2500; the e2e suite uses 50)
 */
import { mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import type { AgentRunner } from "@tilth/shared";
import { buildApp } from "./app.ts";
import { Brain } from "./brain/brain.ts";
import { NotesIndex } from "./brain/notes-index.ts";
import { Store } from "./db/store.ts";
import { Farm } from "./engine/farm.ts";
import { seedStarterFarm } from "./farm/farmhands.ts";
import { ClaudeCodeRunner } from "./runners/claude-code-runner.ts";
import { createMockFarmRunner } from "./runners/mock-farm.ts";

const { values } = parseArgs({
  options: {
    brain: { type: "string" },
    data: { type: "string" },
    port: { type: "string" },
    mock: { type: "boolean", default: false },
    claude: { type: "string" },
    web: { type: "string" },
  },
});

const brainRoot = resolve(values.brain ?? process.env.TILTH_BRAIN ?? join(homedir(), "Tilth", "Brain"));
const dataDir = resolve(values.data ?? process.env.TILTH_DATA ?? join(homedir(), ".tilth"));
const port = Number(values.port ?? process.env.TILTH_PORT ?? 4747);
const mock = values.mock || process.env.TILTH_MOCK === "1";
const here = dirname(fileURLToPath(import.meta.url));
const webDist = resolve(values.web ?? join(here, "..", "..", "web", "dist"));

mkdirSync(dataDir, { recursive: true });
const brain = new Brain(brainRoot);
await brain.ensureLayout();
const created = await seedStarterFarm(brain);
const store = new Store(join(dataDir, "tilth.db"));
const index = new NotesIndex(store.db, brain.root);
const counts = await index.rebuild();
index.watch();

const command = values.claude ?? process.env.TILTH_CLAUDE;
const mockDelay = Number(process.env.TILTH_MOCK_DELAY_MS);
const runner: AgentRunner = mock ? createMockFarmRunner(Number.isFinite(mockDelay) && mockDelay >= 0 ? mockDelay : undefined) : new ClaudeCodeRunner(command ? { command } : {});
const farm = new Farm({ store, brain, index, runner, log: (m) => console.log(`[farm] ${m}`) });
const recovered = farm.recover();

const app = await buildApp({ farm, index, webDist, runnerName: runner.name, brainRoot: brain.root });
await app.listen({ host: "127.0.0.1", port });

console.log(`Tilth is up at http://127.0.0.1:${port}`);
console.log(`  Brain: ${brain.root} (${counts.total} notes indexed${created.length ? `; created ${created.join(", ")}` : ""})`);
console.log(`  Data:  ${join(dataDir, "tilth.db")}`);
console.log(`  Runner: ${runner.name}${mock ? " (no tokens)" : ""}${recovered.length ? `; resuming ${recovered.length} job(s)` : ""}`);

let stopping = false;
const stop = async () => {
  if (stopping) return;
  stopping = true;
  console.log("Stopping. Jobs still running will resume on next start.");
  await app.close();
  await index.close();
  store.close();
  process.exit(0);
};
process.on("SIGINT", stop);
process.on("SIGTERM", stop);
