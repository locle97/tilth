import { describe, expect, it } from "vitest";
import WebSocket from "ws";
import type { JobDetail, LiveMessage } from "@tilth/shared";
import { buildApp, isLocalOrigin } from "../src/app.ts";
import { MockRunner, type MockScript } from "../src/runners/mock-runner.ts";
import { makeFarm, until } from "./farm-helpers.ts";

async function setup(script: MockScript[] = [{ text: "# Hello\n\nWorld.", delayMs: 50 }]) {
  const t = await makeFarm(new MockRunner({ script }));
  const app = await buildApp({ farm: t.farm, index: t.index });
  return { ...t, app };
}

describe("HTTP API", () => {
  it("lists the six starter Blueprints with their plans and estimates", async () => {
    const { app } = await setup();
    const bps = (await app.inject({ method: "GET", url: "/api/blueprints" })).json() as { id: string; plan: { worstCaseRuns: number; estimate: { low: number } } | null; issues: unknown[] }[];
    expect(bps.map((b) => b.id)).toEqual(["bp_solo", "bp_split_merge", "bp_relay", "bp_maker_checkers", "bp_bake_off", "bp_huddle"]);
    for (const b of bps) {
      expect(b.issues).toEqual([]);
      expect(b.plan!.estimate.low).toBeGreaterThan(0);
    }
    const est = (await app.inject({ method: "POST", url: "/api/estimate", payload: { blueprint: "bp_solo", agent: "wren" } })).json() as { plan: { estimate: { low: number } } };
    // Wren searches the web, so Solo with Wren costs more than Solo with Tansy.
    const tansy = (await app.inject({ method: "POST", url: "/api/estimate", payload: { blueprint: "bp_solo", agent: "tansy" } })).json() as { plan: { estimate: { low: number } } };
    expect(est.plan.estimate.low).toBeGreaterThan(tansy.plan.estimate.low);
    await app.close();
  });

  it("runs a Blueprint job, and raises the budget of a capped one", async () => {
    const { app, farm } = await setup([{ text: "# Piece" }]);
    const { id } = (await app.inject({ method: "POST", url: "/api/jobs", payload: { task: "Price eggs", blueprint: "bp_bake_off", budget: 0.01 } })).json() as { id: string };
    await farm.settled(id);
    let job = (await app.inject({ method: "GET", url: `/api/jobs/${id}` })).json() as JobDetail;
    expect(job.pauseReason).toBe("budget_cap");
    expect((await app.inject({ method: "POST", url: `/api/jobs/${id}/budget`, payload: { buckets: 40 } })).json()).toEqual({ ok: true });
    await app.inject({ method: "POST", url: `/api/jobs/${id}/resume` });
    await farm.settled(id);
    job = (await app.inject({ method: "GET", url: `/api/jobs/${id}` })).json() as JobDetail;
    expect(job.status).toBe("delivered");
    expect(job.budget).toBe(40);
    expect(job.plan?.waves).toHaveLength(3);
    expect(job.layout?.id).toBe("bp_bake_off");
    await app.close();
  });

  it("lists farmhands without their prompts", async () => {
    const { app } = await setup();
    const res = await app.inject({ method: "GET", url: "/api/farmhands" });
    const hands = res.json() as Record<string, unknown>[];
    expect(hands.map((h) => h.id).sort()).toEqual(["fitch", "foreman", "juniper", "pip", "tansy", "wren"]);
    expect(hands[0]).not.toHaveProperty("roleText");
    await app.close();
  });

  it("creates a job, shows usage, accepts it", async () => {
    const { app, farm } = await setup();
    const created = await app.inject({ method: "POST", url: "/api/jobs", payload: { task: "Say hello", agent: "tansy" } });
    expect(created.statusCode).toBe(201);
    const { id } = created.json() as { id: string };
    await farm.settled(id);
    const job = (await app.inject({ method: "GET", url: `/api/jobs/${id}` })).json() as JobDetail;
    expect(job.status).toBe("delivered");
    expect(job.deliverable?.text).toContain("World.");
    expect(job.usage.outputTokens).toBeGreaterThan(0);
    const accepted = await app.inject({ method: "POST", url: `/api/jobs/${id}/accept` });
    expect(accepted.json()).toEqual({ path: expect.stringMatching(/^Inbox\//) });
    const again = await app.inject({ method: "POST", url: `/api/jobs/${id}/accept` });
    expect(again.statusCode).toBe(409);
    await app.close();
  });

  it("revise accepts both 'note' and 'revise: note'", async () => {
    const { app, farm, store } = await setup([{ text: "# One" }, { text: "# Two" }]);
    const { id } = (await app.inject({ method: "POST", url: "/api/jobs", payload: { task: "Draft", agent: "tansy" } })).json() as { id: string };
    await farm.settled(id);
    const r = await app.inject({ method: "POST", url: `/api/jobs/${id}/revise`, payload: { note: "revise: fewer words" } });
    expect(r.json()).toEqual({ revision: 1 });
    await farm.settled(id);
    expect(store.revisions(id)[0]!.note).toBe("fewer words");
    await app.close();
  });

  it("validates input", async () => {
    const { app } = await setup();
    expect((await app.inject({ method: "POST", url: "/api/jobs", payload: { agent: "tansy" } })).statusCode).toBe(400);
    expect((await app.inject({ method: "POST", url: "/api/jobs", payload: { task: "x", blueprint: "bp_nope" } })).statusCode).toBe(404);
    expect((await app.inject({ method: "POST", url: "/api/jobs", payload: { task: "x", budget: 500 } })).statusCode).toBe(400);
    expect((await app.inject({ method: "POST", url: "/api/jobs", payload: { task: "x", agent: "ghost" } })).statusCode).toBe(400);
    expect((await app.inject({ method: "GET", url: "/api/jobs/nope" })).statusCode).toBe(404);
    await app.close();
  });
});

describe("WebSocket stream", () => {
  it("replays past events, then streams new events and live text", async () => {
    const { app, farm } = await setup();
    const first = await farm.createJob("Before connecting", "pip");
    await farm.settled(first);
    await app.listen({ host: "127.0.0.1", port: 0 });
    const port = (app.server.address() as { port: number }).port;
    const got: LiveMessage[] = [];
    const ws = new WebSocket(`ws://127.0.0.1:${port}/api/stream?since=0`);
    ws.on("message", (d) => got.push(JSON.parse(String(d)) as LiveMessage));
    await until(() => got.some((m) => m.kind === "hello"));
    expect(got.filter((m) => m.kind === "event" && m.event.jobId === first).length).toBeGreaterThan(5);

    const second = await farm.createJob("After connecting", "pip");
    await farm.settled(second);
    await until(() => got.some((m) => m.kind === "event" && m.event.jobId === second && m.event.type === "job.status" && m.event.data.status === "delivered"));
    expect(got.some((m) => m.kind === "text" && m.jobId === second)).toBe(true);
    // Seqs arrive strictly increasing.
    const seqs = got.flatMap((m) => (m.kind === "event" ? [m.event.seq] : []));
    expect([...seqs].sort((a, b) => a - b)).toEqual(seqs);
    ws.close();
    await app.close();
  });

  it("resumes from a given seq without repeats", async () => {
    const { app, farm, store } = await setup();
    const id = await farm.createJob("Something", "pip");
    await farm.settled(id);
    const mid = Math.floor(store.lastSeq() / 2);
    await app.listen({ host: "127.0.0.1", port: 0 });
    const port = (app.server.address() as { port: number }).port;
    const got: LiveMessage[] = [];
    const ws = new WebSocket(`ws://127.0.0.1:${port}/api/stream?since=${mid}`);
    ws.on("message", (d) => got.push(JSON.parse(String(d)) as LiveMessage));
    await until(() => got.some((m) => m.kind === "hello"));
    const seqs = got.flatMap((m) => (m.kind === "event" ? [m.event.seq] : []));
    expect(seqs[0]).toBe(mid + 1);
    expect(seqs.at(-1)).toBe(store.lastSeq());
    ws.close();
    await app.close();
  });

  it("refuses browser connections from other origins", async () => {
    expect(isLocalOrigin(undefined)).toBe(true);
    expect(isLocalOrigin("http://127.0.0.1:4747")).toBe(true);
    expect(isLocalOrigin("http://localhost:5173")).toBe(true);
    expect(isLocalOrigin("https://evil.example")).toBe(false);
    expect(isLocalOrigin("http://127.0.0.1.evil.example")).toBe(false);
    const { app } = await setup();
    await app.listen({ host: "127.0.0.1", port: 0 });
    const port = (app.server.address() as { port: number }).port;
    const code = await new Promise<number>((resolve) => {
      const ws = new WebSocket(`ws://127.0.0.1:${port}/api/stream`, { headers: { origin: "https://evil.example" } });
      ws.on("close", (c) => resolve(c));
      ws.on("error", () => resolve(-1));
    });
    expect(code).toBe(1008);
    await app.close();
  });
});
