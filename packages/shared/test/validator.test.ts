import { describe, expect, it } from "vitest";
import { compile, type CompileContext } from "../src/index.ts";
import { CORPUS } from "./corpus.ts";

const ROSTER: CompileContext["roster"] = ["foreman", "wren", "tansy", "pip", "juniper", "fitch"].map((id) => ({
  id,
  tools: id === "wren" || id === "fitch" ? ["WebSearch"] : [],
  preferredTier: "standard" as const,
}));
const ctx: CompileContext = { roster: ROSTER };

describe("validator corpus", () => {
  it("has at least 40 layouts", () => {
    expect(CORPUS.length).toBeGreaterThanOrEqual(40);
  });

  for (const c of CORPUS) {
    it(c.errors.length ? `rejects: ${c.name} (${c.errors.join(", ")})` : `accepts: ${c.name}`, () => {
      const r = compile(c.layout, ctx);
      const errors = [...new Set(r.issues.filter((i) => i.level === "error").map((i) => i.rule))];
      const warnings = [...new Set(r.issues.filter((i) => i.level === "warning").map((i) => i.rule))];
      if (c.errors.length) {
        expect(r.ok).toBe(false);
        expect(r.plan).toBeNull();
        for (const rule of c.errors) expect(errors, JSON.stringify(r.issues)).toContain(rule);
      } else {
        expect(errors, JSON.stringify(r.issues)).toEqual([]);
        expect(r.ok).toBe(true);
      }
      for (const w of c.warnings ?? []) expect(warnings).toContain(w);
      // Every issue says something useful.
      for (const i of r.issues) expect(i.message.length).toBeGreaterThan(10);
    });
  }

  it("rejects 100% of the invalid corpus", () => {
    const invalid = CORPUS.filter((c) => c.errors.length);
    const caught = invalid.filter((c) => {
      const r = compile(c.layout, ctx);
      return !r.ok && c.errors.every((rule) => r.issues.some((i) => i.level === "error" && i.rule === rule));
    });
    expect(caught.length).toBe(invalid.length);
    expect(invalid.length).toBeGreaterThanOrEqual(30);
  });
});
