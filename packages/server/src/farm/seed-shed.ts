/**
 * The Seed Shed (design §5.2, §9.4): the only node that reads the Brain.
 * It loads pinned notes plus the top-k search hits for the task. Each note is
 * cut to 1,500 tokens and the whole packet to 8,000, and the list of what was
 * loaded goes on the board so the owner sees what the farm "knew".
 */
import type { LoadedNote } from "@tilth/shared";
import type { Brain } from "../brain/brain.ts";
import { noteTitle, type NotesIndex } from "../brain/notes-index.ts";
import type { NoteContent } from "./prompt.ts";

export const NOTE_TOKEN_CAP = 1_500;
export const PACKET_TOKEN_CAP = 8_000;
export const DEFAULT_TOP_K = 5;

/** Rough tokens for English text; good enough for caps (the real count comes back from the run). */
export const estimateTokens = (s: string) => Math.ceil(s.length / 4);

export interface SeedPacket {
  notes: LoadedNote[];
  contents: NoteContent[];
}

function cut(text: string, maxTokens: number): { text: string; truncated: boolean } {
  const maxChars = maxTokens * 4;
  if (text.length <= maxChars) return { text, truncated: false };
  const slice = text.slice(0, maxChars);
  const lastBreak = slice.lastIndexOf("\n");
  return { text: `${lastBreak > maxChars * 0.6 ? slice.slice(0, lastBreak) : slice}\n\n[… cut to fit]`, truncated: true };
}

export async function loadSeedPacket(
  brain: Brain,
  index: NotesIndex,
  task: string,
  opts: { pinned?: string[]; topK?: number } = {},
): Promise<SeedPacket> {
  const picks: { path: string; via: LoadedNote["via"] }[] = (opts.pinned ?? []).map((path) => ({ path, via: "pinned" as const }));
  for (const hit of index.search(task, opts.topK ?? DEFAULT_TOP_K)) {
    if (!picks.some((p) => p.path === hit.path)) picks.push({ path: hit.path, via: "search" });
  }
  const notes: LoadedNote[] = [];
  const contents: NoteContent[] = [];
  let budget = PACKET_TOKEN_CAP;
  for (const p of picks) {
    if (budget <= 50) break;
    let raw: string;
    try {
      raw = await brain.read(p.path);
    } catch {
      continue; // deleted since it was indexed
    }
    const title = noteTitle(p.path, raw);
    const c = cut(raw, Math.min(NOTE_TOKEN_CAP, budget));
    const tokens = estimateTokens(c.text);
    budget -= tokens;
    notes.push({ path: p.path, title, via: p.via, tokens, truncated: c.truncated });
    contents.push({ path: p.path, title, text: c.text });
  }
  return { notes, contents };
}
