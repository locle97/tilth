import { EventEmitter } from "node:events";
import { PassThrough, Writable } from "node:stream";
import type { ChildProcess } from "node:child_process";
import type { RunRequest } from "@tilth/shared";

export function req(over: Partial<RunRequest> = {}): RunRequest {
  return {
    runId: "run_1",
    systemPrompt: "You are Wren.",
    userPrompt: "What is tilth?",
    modelTier: "standard",
    allowedTools: [],
    timeoutMs: 5000,
    maxTurns: 12,
    ...over,
  };
}

/** A fake child process that prints the given stdout lines and exits. */
export function fakeChild(lines: string[], opts: { code?: number; hang?: boolean; stderr?: string } = {}) {
  const ee = new EventEmitter() as ChildProcess & EventEmitter;
  const stdout = new PassThrough();
  const stderr = new PassThrough();
  let stdinText = "";
  const stdin = new Writable({
    write(chunk, _enc, cb) {
      stdinText += chunk.toString();
      cb();
    },
  });
  Object.assign(ee, { stdout, stderr, stdin, exitCode: null as number | null });
  const kills: string[] = [];
  (ee as unknown as { kill: (s: string) => boolean }).kill = (sig: string) => {
    kills.push(sig);
    finish(null);
    return true;
  };
  let done = false;
  const finish = (code: number | null) => {
    if (done) return;
    done = true;
    stdout.end();
    stderr.end();
    (ee as unknown as { exitCode: number | null }).exitCode = code ?? 143;
    setImmediate(() => ee.emit("close", code));
  };
  // Output starts only once the runner has spawned the "process", as with a real child.
  const spawn = () => {
    setImmediate(() => {
      for (const l of lines) stdout.write(l + "\n");
      if (opts.stderr) stderr.write(opts.stderr);
      if (!opts.hang) finish(opts.code ?? 0);
    });
    return ee as ChildProcess;
  };
  return { spawn, kills, stdin: () => stdinText };
}
