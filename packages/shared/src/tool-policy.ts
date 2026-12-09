/**
 * Hard rule 1 (design §10): no Bash and no file tools for any agent, ever.
 *
 * This is an allowlist of allowlists: a run may only name tools whose *kind*
 * Tilth understands. Built-in tools are limited to web search and web fetch;
 * anything else must be a connector (MCP) tool, whose read/write class is
 * checked separately by the tool registry (M4). Everything else is refused
 * before a process is spawned.
 */

export const SAFE_BUILTIN_TOOLS = ["WebSearch", "WebFetch"] as const;

/** Named explicitly so refusals can say why; anything not safe is refused anyway. */
export const FORBIDDEN_TOOLS = [
  "Bash",
  "BashOutput",
  "KillShell",
  "PowerShell",
  "Read",
  "Write",
  "Edit",
  "MultiEdit",
  "NotebookEdit",
  "NotebookRead",
  "Glob",
  "Grep",
  "LS",
  "Task",
  "Agent",
] as const;

const MCP_TOOL = /^mcp__[A-Za-z0-9_-]+__[A-Za-z0-9_.-]+$/;

export type ToolKind = "builtin" | "connector";

export interface ToolPolicyViolation {
  tool: string;
  reason: string;
}

export function classifyToolName(name: string): ToolKind | null {
  if ((SAFE_BUILTIN_TOOLS as readonly string[]).includes(name)) return "builtin";
  if (MCP_TOOL.test(name)) return "connector";
  return null;
}

export function checkAllowlist(tools: readonly string[]): ToolPolicyViolation[] {
  const out: ToolPolicyViolation[] = [];
  for (const raw of tools) {
    const tool = raw.trim();
    // "Bash(git *)" style permission patterns name the tool before the paren.
    const base = tool.replace(/\(.*$/, "");
    if (tool !== base) {
      out.push({ tool, reason: "Permission patterns are not allowed; name the tool only." });
      continue;
    }
    if ((FORBIDDEN_TOOLS as readonly string[]).includes(base)) {
      out.push({ tool, reason: `${base} is a shell, file or sub-agent tool, which no farmhand may have.` });
      continue;
    }
    if (classifyToolName(base) === null) {
      out.push({ tool, reason: "Unknown tool. Only WebSearch, WebFetch and connector (mcp__) tools are allowed." });
    }
  }
  return out;
}

export class ToolPolicyError extends Error {
  readonly violations: ToolPolicyViolation[];
  constructor(violations: ToolPolicyViolation[]) {
    super(`Refused before start: ${violations.map((v) => `${v.tool} (${v.reason})`).join("; ")}`);
    this.name = "ToolPolicyError";
    this.violations = violations;
  }
}

/** Throws ToolPolicyError if any tool in the list breaks hard rule 1. */
export function assertAllowlistSafe(tools: readonly string[]): void {
  const v = checkAllowlist(tools);
  if (v.length > 0) throw new ToolPolicyError(v);
}
