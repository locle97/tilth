import { useEffect, useRef } from "react";
import type { BlueprintView, DryRunResult, FarmhandView, Issue, JobDetail, JobSummary, Layout, LiveMessage, PlanSummary } from "@tilth/shared";

async function call<T>(method: string, url: string, body?: unknown): Promise<T> {
  const res = await fetch(url, {
    method,
    headers: body === undefined ? {} : { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = (await res.json().catch(() => ({}))) as { error?: string };
  if (!res.ok) throw new Error(data.error ?? `${res.status} ${res.statusText}`);
  return data as T;
}

export const api = {
  farmhands: () => call<FarmhandView[]>("GET", "/api/farmhands"),
  jobs: () => call<JobSummary[]>("GET", "/api/jobs"),
  job: (id: string) => call<JobDetail>("GET", `/api/jobs/${encodeURIComponent(id)}`),
  blueprints: () => call<BlueprintView[]>("GET", "/api/blueprints"),
  estimate: (blueprint: string, agent: string) => call<{ plan: PlanSummary | null; issues: Issue[] }>("POST", "/api/estimate", { blueprint, agent }),
  estimateLayout: (layout: Layout) => call<{ plan: PlanSummary | null; issues: Issue[] }>("POST", "/api/estimate", { layout }),
  dryRun: (layout: Layout, gauges: Record<string, number>) => call<DryRunResult>("POST", "/api/dry-run", { layout, gauges }),
  saveBlueprint: (layout: Layout) => call<BlueprintView>("POST", "/api/blueprints", { layout }),
  removeBlueprint: (id: string) => call<{ ok: true }>("DELETE", `/api/blueprints/${encodeURIComponent(id)}`),
  createJob: (body: { task: string; agent?: string; blueprint?: string; layout?: Layout; budget?: number }) => call<{ id: string }>("POST", "/api/jobs", body),
  setBudget: (id: string, buckets: number) => call<{ ok: true }>("POST", `/api/jobs/${encodeURIComponent(id)}/budget`, { buckets }),
  finish: (id: string) => call<{ ok: true }>("POST", `/api/jobs/${encodeURIComponent(id)}/finish`),
  accept: (id: string) => call<{ path: string }>("POST", `/api/jobs/${encodeURIComponent(id)}/accept`),
  revise: (id: string, note: string) => call<{ revision: number }>("POST", `/api/jobs/${encodeURIComponent(id)}/revise`, { note }),
  cancel: (id: string) => call<{ ok: true }>("POST", `/api/jobs/${encodeURIComponent(id)}/cancel`),
  resume: (id: string) => call<{ ok: true }>("POST", `/api/jobs/${encodeURIComponent(id)}/resume`),
};

/**
 * The live stream. Reconnects with backoff and asks for events after the last
 * seq it saw, so nothing is missed across a server restart.
 */
export function useStream(onMessage: (m: LiveMessage) => void, onConnected: (up: boolean) => void): void {
  const handler = useRef(onMessage);
  const status = useRef(onConnected);
  useEffect(() => {
    handler.current = onMessage;
    status.current = onConnected;
  });
  useEffect(() => {
    let lastSeq = 0;
    let ws: WebSocket | null = null;
    let stopped = false;
    let delay = 500;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const connect = () => {
      const proto = location.protocol === "https:" ? "wss" : "ws";
      ws = new WebSocket(`${proto}://${location.host}/api/stream?since=${lastSeq}`);
      ws.onopen = () => {
        delay = 500;
        status.current(true);
      };
      ws.onmessage = (ev) => {
        const m = JSON.parse(String(ev.data)) as LiveMessage;
        if (m.kind === "event") {
          if (m.event.seq <= lastSeq) return;
          lastSeq = m.event.seq;
        }
        handler.current(m);
      };
      ws.onclose = () => {
        status.current(false);
        if (stopped) return;
        timer = setTimeout(connect, delay);
        delay = Math.min(delay * 2, 8000);
      };
    };
    connect();
    return () => {
      stopped = true;
      clearTimeout(timer);
      ws?.close();
    };
  }, []);
}
