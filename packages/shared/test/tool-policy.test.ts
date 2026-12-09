import { describe, expect, it } from "vitest";
import { assertAllowlistSafe, checkAllowlist, classifyToolName, ToolPolicyError } from "../src/index.ts";

describe("tool policy (hard rule 1)", () => {
  it("accepts an empty list, web tools and connector tools", () => {
    expect(checkAllowlist([])).toEqual([]);
    expect(checkAllowlist(["WebSearch", "WebFetch", "mcp__mail__search_messages"])).toEqual([]);
  });

  it.each(["Bash", "Read", "Write", "Edit", "Glob", "Grep", "NotebookEdit", "Task", "Agent", "PowerShell"])(
    "refuses %s",
    (tool) => {
      expect(() => assertAllowlistSafe([tool])).toThrow(ToolPolicyError);
    },
  );

  it("refuses permission patterns such as Bash(git *)", () => {
    expect(checkAllowlist(["Bash(git *)"])[0]?.reason).toMatch(/patterns/);
    expect(checkAllowlist(["WebSearch(foo)"])).toHaveLength(1);
  });

  it("refuses unknown names rather than guessing", () => {
    expect(checkAllowlist(["Shell"])).toHaveLength(1);
    expect(checkAllowlist(["mcp__onlyserver"])).toHaveLength(1);
    expect(classifyToolName("mcp__a__b")).toBe("connector");
  });

  it("reports every violation, not just the first", () => {
    try {
      assertAllowlistSafe(["WebSearch", "Bash", "Write"]);
      expect.unreachable();
    } catch (e) {
      expect((e as ToolPolicyError).violations.map((v) => v.tool)).toEqual(["Bash", "Write"]);
    }
  });
});
