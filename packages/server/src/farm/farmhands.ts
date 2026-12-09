/**
 * Farmhand files (design §9.1): one markdown file per farmhand in
 * `Brain/Hands/<id>.md`, with YAML front matter, a `## Role` section and a
 * `## Standing rules` list. The files are the source of truth; edit them in
 * any markdown editor and the next run picks the change up.
 */
import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { parse as parseYaml } from "yaml";
import { checkAllowlist, type FarmhandView, type ModelTier } from "@tilth/shared";
import type { Brain } from "../brain/brain.ts";

export interface Farmhand extends FarmhandView {
  /** The `## Role` section, used as the start of the system prompt. */
  roleText: string;
}

/** Farm tool names used in files → backend tool names. */
const TOOL_ALIASES: Record<string, string> = {
  web_search: "WebSearch",
  web_fetch: "WebFetch",
  websearch: "WebSearch",
  webfetch: "WebFetch",
};

const TIERS: readonly ModelTier[] = ["fast", "standard", "deep"];
const ID = /^[a-z][a-z0-9-]{0,31}$/;

/** Splits `## Heading` sections of a markdown body. Keys are lower-cased headings. */
export function sections(body: string): Map<string, string> {
  const out = new Map<string, string>();
  let current = "";
  let buf: string[] = [];
  for (const line of body.split(/\r?\n/)) {
    const h = /^##\s+(.+?)\s*$/.exec(line);
    if (h) {
      out.set(current, buf.join("\n").trim());
      current = h[1]!.toLowerCase();
      buf = [];
    } else {
      buf.push(line);
    }
  }
  out.set(current, buf.join("\n").trim());
  return out;
}

/** `- rule` lines of a section. */
export function bullets(text: string | undefined): string[] {
  return (text ?? "")
    .split(/\r?\n/)
    .map((l) => /^\s*[-*]\s+(.+?)\s*$/.exec(l)?.[1])
    .filter((x): x is string => !!x);
}

export function parseFarmhand(text: string, fileName: string): Farmhand {
  const warnings: string[] = [];
  const fm = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(text);
  let meta: Record<string, unknown> = {};
  let body = text;
  if (fm) {
    try {
      meta = (parseYaml(fm[1]!) as Record<string, unknown>) ?? {};
    } catch (e) {
      warnings.push(`Front matter could not be read: ${(e as Error).message}`);
    }
    body = fm[2]!;
  } else {
    warnings.push("No front matter; using the file name as the id.");
  }
  const fileId = fileName.replace(/\.md$/i, "").toLowerCase();
  let id = typeof meta.id === "string" ? meta.id.toLowerCase() : fileId;
  if (!ID.test(id)) {
    warnings.push(`Id "${id}" is not a simple lower-case name; using "${fileId}".`);
    id = fileId;
  }
  const name = typeof meta.name === "string" && meta.name.trim() ? meta.name.trim() : id[0]!.toUpperCase() + id.slice(1);
  const role = typeof meta.role === "string" ? meta.role : "Farmhand";
  const skills = Array.isArray(meta.skills) ? meta.skills.map(String) : [];
  let preferredTier: ModelTier = "standard";
  if (typeof meta.preferred_tier === "string") {
    if ((TIERS as readonly string[]).includes(meta.preferred_tier)) preferredTier = meta.preferred_tier as ModelTier;
    else warnings.push(`Unknown tier "${meta.preferred_tier}"; using standard.`);
  }

  const tools: string[] = [];
  for (const raw of Array.isArray(meta.default_tools) ? meta.default_tools.map(String) : []) {
    if (raw.startsWith("connector:")) {
      warnings.push(`"${raw}" needs the connector registry (M4); ignored for now.`);
      continue;
    }
    const t = TOOL_ALIASES[raw.toLowerCase()] ?? raw;
    const bad = checkAllowlist([t]);
    if (bad.length) {
      warnings.push(`Tool "${raw}" removed: ${bad[0]!.reason}`);
      continue;
    }
    if (!tools.includes(t)) tools.push(t);
  }

  const secs = sections(body);
  const roleText = secs.get("role") || secs.get("") || `You are ${name}, a ${role.toLowerCase()} on the farm.`;
  const rules = bullets(secs.get("standing rules"));
  return { id, name, role, skills, tools, preferredTier, rules, warnings, roleText };
}

export async function loadFarmhands(brain: Brain): Promise<Farmhand[]> {
  const dir = join(brain.root, "Hands");
  let files: string[];
  try {
    files = (await readdir(dir)).filter((f) => /\.md$/i.test(f) && !f.startsWith("."));
  } catch {
    return [];
  }
  const out: Farmhand[] = [];
  const seen = new Set<string>();
  for (const f of files.sort()) {
    const hand = parseFarmhand(await brain.read(`Hands/${f}`), f);
    if (seen.has(hand.id)) continue;
    seen.add(hand.id);
    out.push(hand);
  }
  return out;
}

/** Farm-wide standing rules from `Farm/rules.md` (the bullets under `## Standing rules`, or all bullets). */
export async function loadFarmRules(brain: Brain): Promise<string[]> {
  if (!(await brain.exists("Farm/rules.md"))) return [];
  const text = await brain.read("Farm/rules.md");
  const secs = sections(text.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, ""));
  return secs.has("standing rules") ? bullets(secs.get("standing rules")) : bullets(text);
}

export const STARTER_HANDS: Record<string, string> = {
  "wren.md": `---
id: wren
name: Wren
role: Researcher
skills: [web research, source evaluation, briefs]
default_tools: [web_search, web_fetch]
preferred_tier: standard
---
## Role
You are Wren, the researcher on the farm. You answer questions with short, sourced briefs: what is known, how sure it is, and where it comes from. You read widely but write tightly.

## Standing rules
- Prefer primary sources; mark anything from a single source as unconfirmed.
- End with a "Sources" list of the URLs you actually used.
`,
  "tansy.md": `---
id: tansy
name: Tansy
role: Writer
skills: [drafting, plain language, structure]
default_tools: []
preferred_tier: standard
---
## Role
You are Tansy, the writer on the farm. You turn a task and the material you are given into a clear, finished piece of writing in the owner's voice: plain words, short paragraphs, a useful title.

## Standing rules
- Write for a busy reader: lead with the point.
- Do not invent facts that are not in the task or the notes; say what is missing instead.
`,
  "pip.md": `---
id: pip
name: Pip
role: Summariser
skills: [condensing, note synthesis, key points]
default_tools: []
preferred_tier: standard
---
## Role
You are Pip, the summariser on the farm. You read the owner's notes and condense them into what matters: the key points, how they connect, and what is still open. You stay faithful to the notes.

## Standing rules
- Cite the note each point comes from, as a wikilink like [[Note title]].
- If the notes do not cover the question, say so plainly instead of filling the gap.
`,
  "foreman.md": `---
id: foreman
name: Foreman
role: Foreman
skills: [planning, merging, final wording]
default_tools: []
preferred_tier: standard
---
## Role
You are Foreman, the lead hand of the farm. You run the Barn: you take the pieces your farmhands bring in and turn them into one finished deliverable for the owner. You judge fairly between pieces, keep what is good in each, and write the final wording yourself.

## Standing rules
- Lead with the answer or recommendation, then the support for it.
- When pieces disagree, say which you trusted and why.
`,
  "juniper.md": `---
id: juniper
name: Juniper
role: Editor
skills: [tone, clarity, consistency]
default_tools: []
preferred_tier: standard
---
## Role
You are Juniper, the editor on the farm. You make writing clear, consistent and easy to read without changing what it says. When you inspect, you review for clarity and tone and say exactly where and how to fix each problem.

## Standing rules
- Never add facts; only change how things are said.
- Prefer short sentences and plain words.
`,
  "fitch.md": `---
id: fitch
name: Fitch
role: Fact-checker
skills: [claims against sources, numbers, citations]
default_tools: [web_search]
preferred_tier: standard
---
## Role
You are Fitch, the fact-checker on the farm. You check claims against the notes, the sources given and, where needed, the web. You flag anything unsupported, wrong or invented, and you say how sure you are.

## Standing rules
- A number with no source is an issue.
- Separate "wrong" from "unsupported": both matter, but differently.
`,
};

export const STARTER_FARM_RULES = `# Farm rules

Standing rules here apply to every farmhand. Add one per line under the heading.

## Standing rules
- Write in plain English and use ISO dates (2026-12-09).
`;

/** Creates the starter farmhands and farm rules, only where missing. */
export async function seedStarterFarm(brain: Brain): Promise<string[]> {
  const created: string[] = [];
  for (const [file, text] of Object.entries(STARTER_HANDS)) if (await brain.seedFile(`Hands/${file}`, text)) created.push(`Hands/${file}`);
  if (await brain.seedFile("Farm/rules.md", STARTER_FARM_RULES)) created.push("Farm/rules.md");
  return created;
}
