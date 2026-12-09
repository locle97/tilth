/**
 * HTTP + WebSocket API (design §6.1). Binds to 127.0.0.1 only. The per-install
 * request token from hard rule 6 arrives with M4; the WebSocket already refuses
 * other origins.
 */
import { existsSync } from "node:fs";
import Fastify, { type FastifyInstance } from "fastify";
import websocket from "@fastify/websocket";
import fastifyStatic from "@fastify/static";
import { parseReviseCommand, type CreateJobBody, type DryRunBody, type EstimateBody, type LiveMessage, type ReviseBody } from "@tilth/shared";
import type { NotesIndex } from "./brain/notes-index.ts";
import { dryRun } from "./engine/dry-run.ts";
import { FarmError, type Farm } from "./engine/farm.ts";

export interface AppOptions {
  farm: Farm;
  index: NotesIndex;
  /** Built web app to serve at `/`, if present. */
  webDist?: string;
  runnerName?: string;
  brainRoot?: string;
  logger?: boolean;
}

/** Browser origins allowed on the WebSocket: the app itself on loopback. */
export function isLocalOrigin(origin: string | undefined): boolean {
  if (!origin) return true; // not a browser
  try {
    const u = new URL(origin);
    return u.protocol === "http:" && (u.hostname === "127.0.0.1" || u.hostname === "localhost" || u.hostname === "[::1]");
  } catch {
    return false;
  }
}

export async function buildApp(o: AppOptions): Promise<FastifyInstance> {
  const app = Fastify({ logger: o.logger ?? false, bodyLimit: 64 * 1024 });
  const { farm, index } = o;
  const store = farm.store;

  app.setErrorHandler((err, _req, reply) => {
    if (err instanceof FarmError) return reply.code(err.status).send({ error: err.message });
    const status = (err as { statusCode?: number }).statusCode ?? 500;
    if (status >= 500) app.log.error(err);
    return reply.code(status).send({ error: status >= 500 ? "Something went wrong on the farm." : (err as Error).message });
  });

  await app.register(websocket, { options: { maxPayload: 4096 } });

  app.get("/api/health", async () => ({ ok: true, runner: o.runnerName ?? "unknown", brain: o.brainRoot ?? null, notes: index.count() }));

  app.get("/api/farmhands", async () => {
    const hands = await farm.farmhands();
    return hands.map(({ roleText: _r, ...h }) => h);
  });

  app.get("/api/blueprints", async () => farm.blueprints());

  /** Save a plan (or, for older clients, a layout) to the library of saved plans. */
  app.post<{ Body: { layout?: unknown; plan?: unknown } }>(
    "/api/blueprints",
    { schema: { body: { type: "object", properties: { layout: { type: "object" }, plan: { type: "object" } } } } },
    async (req, reply) => {
      if (req.body.plan !== undefined) return reply.code(201).send(await farm.savePlan(req.body.plan));
      if (req.body.layout === undefined) throw new FarmError(400, "Send a plan to save.");
      return reply.code(201).send(await farm.saveBlueprint(req.body.layout));
    },
  );

  app.delete<{ Params: { id: string } }>("/api/blueprints/:id", async (req) => {
    await farm.removeBlueprint(req.params.id);
    return { ok: true };
  });

  app.post<{ Body: EstimateBody }>(
    "/api/estimate",
    { schema: { body: { type: "object", properties: { blueprint: { type: "string" }, agent: { type: "string" }, layout: { type: "object" }, plan: { type: "object" } } } } },
    async (req) => farm.estimate(req.body.blueprint, req.body.agent, req.body.layout, req.body.plan),
  );

  /** Practice run (§5.2): the plan on the mock runner in a throwaway farm. Never spends tokens. */
  app.post<{ Body: DryRunBody }>(
    "/api/dry-run",
    {
      schema: {
        body: {
          type: "object",
          properties: { layout: { type: "object" }, plan: { type: "object" }, gauges: { type: "object", additionalProperties: { type: "integer", minimum: 0, maximum: 4 } } },
        },
      },
    },
    async (req) => {
      if (req.body.plan !== undefined) {
        const c = await farm.checkPlan(req.body.plan);
        if (!c.ok || !c.layout)
          return { ok: false, issues: c.issues, problems: c.problems, plan: null, steps: [], messages: [], outcome: "failed", outcomeNote: "The plan has problems to fix first.", tokens: 0, elapsedMs: 0 };
        const r = await dryRun(farm.brain, { layout: c.layout, ...(req.body.gauges ? { gauges: req.body.gauges } : {}) });
        return { ...r, problems: c.problems };
      }
      if (req.body.layout === undefined) throw new FarmError(400, "Send a plan for the practice run.");
      return dryRun(farm.brain, req.body);
    },
  );

  app.get("/api/jobs", async () => store.listJobs());

  app.get<{ Params: { id: string } }>("/api/jobs/:id", async (req) => {
    const job = await farm.job(req.params.id);
    if (!job) throw new FarmError(404, "No such job.");
    return job;
  });

  app.post<{ Body: CreateJobBody }>(
    "/api/jobs",
    {
      schema: {
        body: {
          type: "object",
          required: ["task"],
          properties: { task: { type: "string" }, agent: { type: "string" }, blueprint: { type: "string" }, layout: { type: "object" }, plan: { type: "object" }, budget: { type: "number" } },
        },
      },
    },
    async (req, reply) => {
      const { task, agent, blueprint, layout, plan, budget } = req.body;
      const id = await farm.createJob(task, agent, { ...(blueprint ? { blueprint } : {}), ...(layout ? { layout } : {}), ...(plan ? { plan } : {}), ...(budget !== undefined ? { budget } : {}) });
      return reply.code(201).send({ id });
    },
  );

  app.post<{ Params: { id: string }; Body: { buckets: number } }>(
    "/api/jobs/:id/budget",
    { schema: { body: { type: "object", required: ["buckets"], properties: { buckets: { type: "number" } } } } },
    async (req) => {
      await farm.setBudget(req.params.id, req.body.buckets);
      return { ok: true };
    },
  );

  app.post<{ Params: { id: string } }>("/api/jobs/:id/finish", async (req) => {
    await farm.finishEarly(req.params.id);
    return { ok: true };
  });

  app.post<{ Params: { id: string } }>("/api/jobs/:id/accept", async (req) => ({ path: await farm.accept(req.params.id) }));

  app.post<{ Params: { id: string }; Body: ReviseBody }>(
    "/api/jobs/:id/revise",
    { schema: { body: { type: "object", required: ["note"], properties: { note: { type: "string" } } } } },
    async (req) => {
      // Accept both "make it shorter" and "revise: make it shorter".
      const note = parseReviseCommand(req.body.note) ?? req.body.note;
      return { revision: await farm.revise(req.params.id, note) };
    },
  );

  app.post<{ Params: { id: string } }>("/api/jobs/:id/cancel", async (req) => {
    await farm.cancel(req.params.id);
    return { ok: true };
  });

  app.post<{ Params: { id: string } }>("/api/jobs/:id/resume", async (req) => {
    await farm.resume(req.params.id);
    return { ok: true };
  });

  app.get<{ Querystring: { q?: string; k?: string } }>("/api/brain/search", async (req) => index.search(req.query.q ?? "", Math.min(20, Number(req.query.k ?? 8) || 8)));

  app.get<{ Querystring: { since?: string; job?: string } }>("/api/events", async (req) => store.eventsSince(Number(req.query.since ?? 0) || 0, 1000, req.query.job));

  /**
   * Live stream. Replays persisted events after `since`, then pushes new ones
   * and live text as they happen. Reconnecting clients pass their last seq.
   */
  app.get<{ Querystring: { since?: string } }>("/api/stream", { websocket: true }, (socket, req) => {
    if (!isLocalOrigin(req.headers.origin)) {
      socket.close(1008, "origin not allowed");
      return;
    }
    const send = (m: LiveMessage) => {
      if (socket.readyState === socket.OPEN) socket.send(JSON.stringify(m));
    };
    // Subscribe first, then replay, so nothing falls in the gap; the client drops duplicate seqs.
    const offStore = store.subscribe((event) => send({ kind: "event", event }));
    const offLive = farm.onLive(send);
    let since = Number(req.query.since ?? 0) || 0;
    for (;;) {
      const page = store.eventsSince(since, 500);
      for (const event of page) send({ kind: "event", event });
      if (page.length < 500) break;
      since = page[page.length - 1]!.seq;
    }
    send({ kind: "hello", lastSeq: store.lastSeq() });
    socket.on("close", () => {
      offStore();
      offLive();
    });
  });

  if (o.webDist && existsSync(o.webDist)) {
    await app.register(fastifyStatic, { root: o.webDist, wildcard: false });
    app.setNotFoundHandler((req, reply) => {
      if (req.url.startsWith("/api/")) return reply.code(404).send({ error: "Not found" });
      return reply.sendFile("index.html");
    });
  }

  return app;
}
