#!/usr/bin/env node
// PreToolUse hook for a Market Stall commit run (design §8.8 step 4).
// Allows exactly one call whose tool name and canonical arguments match the
// frozen, approved payload in $TILTH_FROZEN_PAYLOAD; blocks everything else.
// Fails closed: any error, including a crash, exits 2 (block).
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { createHash } from "node:crypto";

const sort = (v) => Array.isArray(v) ? v.map(sort) : v && typeof v === "object" ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, sort(v[k])])) : v;
const digest = (v) => createHash("sha256").update(JSON.stringify(sort(v ?? {}))).digest("hex");
const block = (why) => { process.stderr.write(`Tilth Stall guard blocked this call: ${why}\n`); process.exit(2); };

try {
  if (process.env.TILTH_GUARD_CRASH === "1") throw new Error("simulated guard crash");
  const input = JSON.parse(readFileSync(0, "utf8"));
  const frozen = JSON.parse(readFileSync(process.env.TILTH_FROZEN_PAYLOAD, "utf8"));
  const used = process.env.TILTH_GUARD_STATE;
  if (used && existsSync(used)) block("the approved call was already made");
  if (input.tool_name !== frozen.tool) block(`tool ${input.tool_name} is not the approved tool ${frozen.tool}`);
  if (digest(input.tool_input) !== digest(frozen.arguments)) block("arguments differ from the approved payload");
  if (used) writeFileSync(used, "1");
  process.exit(0);
} catch (e) {
  block(`guard error: ${e?.message ?? e}`);
}
