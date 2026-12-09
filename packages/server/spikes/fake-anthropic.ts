import http from "node:http";
import type { AddressInfo } from "node:net";

/**
 * A scripted stand-in for the Anthropic Messages API. Pointing the real
 * Claude Code CLI at it (ANTHROPIC_BASE_URL) lets us test the CLI's own tool
 * gating, hooks and stream format with no login, no tokens and no randomness:
 * the "model" asks for exactly the tool calls we script.
 */
export interface FakeStep {
  text?: string;
  tool?: { name: string; input: unknown };
}

export interface RecordedRequest {
  url: string;
  model: string;
  toolNames: string[];
  system: string;
  /** tool_result blocks the CLI sent back in this request. */
  toolResults: { tool_use_id: string; is_error: boolean; content: string }[];
}

export class FakeAnthropic {
  script: FakeStep[] = [];
  requests: RecordedRequest[] = [];
  private i = 0;
  private server = http.createServer((req, res) => this.handle(req, res));
  url = "";

  async start(): Promise<void> {
    await new Promise<void>((r) => this.server.listen(0, "127.0.0.1", r));
    this.url = `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`;
  }

  async stop(): Promise<void> {
    await new Promise<void>((r) => this.server.close(() => r()));
  }

  reset(script: FakeStep[]): void {
    this.script = script;
    this.requests = [];
    this.i = 0;
  }

  private handle(req: http.IncomingMessage, res: http.ServerResponse): void {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      const url = req.url ?? "";
      if (!url.startsWith("/v1/messages") || url.includes("count_tokens")) {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ input_tokens: 10 }));
        return;
      }
      const j = JSON.parse(body || "{}") as Record<string, unknown>;
      // Side calls (titles, summaries) use no tools and a tiny max_tokens; answer them without consuming the script.
      const sys = JSON.stringify(j.system ?? "");
      const isMain = Array.isArray(j.tools) || (j.messages as unknown[] | undefined)?.length !== 1 || !/title|summar/i.test(sys);
      const messages = (j.messages as { role: string; content: unknown }[]) ?? [];
      const last = messages[messages.length - 1];
      const toolResults = Array.isArray(last?.content)
        ? (last.content as Record<string, unknown>[])
            .filter((b) => b.type === "tool_result")
            .map((b) => ({ tool_use_id: String(b.tool_use_id), is_error: b.is_error === true, content: typeof b.content === "string" ? b.content : JSON.stringify(b.content) }))
        : [];
      this.requests.push({
        url,
        model: String(j.model),
        toolNames: ((j.tools as { name: string }[] | undefined) ?? []).map((t) => t.name),
        system: sys.slice(0, 4000),
        toolResults,
      });
      const step: FakeStep = isMain ? (this.script[this.i++] ?? { text: "Done." }) : { text: "ok" };
      this.reply(res, j, step);
    });
  }

  private reply(res: http.ServerResponse, j: Record<string, unknown>, step: FakeStep): void {
    const id = `msg_fake_${this.requests.length}`;
    type Block = { type: "tool_use"; id: string; name: string; input: unknown } | { type: "text"; text: string };
    const content: Block[] = step.tool
      ? [{ type: "tool_use", id: `toolu_fake_${this.requests.length}`, name: step.tool.name, input: step.tool.input }]
      : [{ type: "text", text: step.text ?? "" }];
    const stop = step.tool ? "tool_use" : "end_turn";
    const usage = { input_tokens: 100, output_tokens: 20, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 };
    if (!j.stream) {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ id, type: "message", role: "assistant", model: j.model, content, stop_reason: stop, usage }));
      return;
    }
    res.writeHead(200, { "content-type": "text/event-stream" });
    const ev = (t: string, d: object) => res.write(`event: ${t}\ndata: ${JSON.stringify({ type: t, ...d })}\n\n`);
    ev("message_start", { message: { id, type: "message", role: "assistant", model: j.model, content: [], stop_reason: null, usage: { ...usage, output_tokens: 1 } } });
    content.forEach((c, index) => {
      if (c.type === "text") {
        ev("content_block_start", { index, content_block: { type: "text", text: "" } });
        ev("content_block_delta", { index, delta: { type: "text_delta", text: c.text } });
      } else {
        ev("content_block_start", { index, content_block: { type: "tool_use", id: c.id, name: c.name, input: {} } });
        ev("content_block_delta", { index, delta: { type: "input_json_delta", partial_json: JSON.stringify(c.input) } });
      }
      ev("content_block_stop", { index });
    });
    ev("message_delta", { delta: { stop_reason: stop, stop_sequence: null }, usage: { output_tokens: 20 } });
    ev("message_stop", {});
    res.end();
  }
}
