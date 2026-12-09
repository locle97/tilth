/**
 * Full-text search over the Brain (design §6.2): SQLite FTS5 over note titles
 * and text, rebuilt from the folder at start-up and kept current by a watcher.
 *
 * What is indexed is the user's knowledge: their own notes and accepted
 * deliverables (filed in Inbox/). Working files are left out: Jobs/ (drafts,
 * boards), Hands/ (farmhand files), Farm/rules.md (already in every prompt),
 * plus dot-folders such as .obsidian.
 */
import { readdir, readFile, stat } from "node:fs/promises";
import { join, relative, sep } from "node:path";
import { watch, type FSWatcher } from "chokidar";
import type { Db } from "../db/sqlite.ts";

export interface SearchHit {
  path: string;
  title: string;
  snippet: string;
  score: number;
}

const EXCLUDED_TOP = new Set(["Jobs", "Hands"]);

/** Accepted deliverables live in Inbox/. */
export const isHarvest = (rel: string): boolean => rel.startsWith("Inbox/");
const MAX_INDEXED_BYTES = 2_000_000;

export function isIndexable(rel: string): boolean {
  const parts = rel.split("/");
  if (parts.some((p) => p.startsWith("."))) return false;
  if (EXCLUDED_TOP.has(parts[0]!)) return false;
  // Farm rules already go into every system prompt; loading them as a note is noise.
  if (rel === "Farm/rules.md") return false;
  return /\.md$/i.test(rel);
}

/** Title: front-matter `title:`, else the first `# heading`, else the file name. */
export function noteTitle(rel: string, text: string): string {
  const fm = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text);
  const t = fm && /^title:\s*["']?(.+?)["']?\s*$/m.exec(fm[1]!);
  if (t) return t[1]!;
  const h = /^#\s+(.+?)\s*#*\s*$/m.exec(text);
  if (h) return h[1]!;
  const name = rel.split("/").pop()!;
  return name.replace(/\.md$/i, "");
}

const STOP = new Set(
  "a an and are as at be but by can do does for from has have how i in is it its me my of on or our please so that the their them this to us was we what when where which who why will with would you your about tell know give make write summarise summarize".split(
    " ",
  ),
);

/** Turns free text into a safe FTS5 query: quoted terms OR-ed together; null if nothing searchable. */
export function toFtsQuery(text: string): string | null {
  const words = (text.toLowerCase().match(/[\p{L}\p{N}][\p{L}\p{N}'-]*/gu) ?? [])
    .map((w) => w.replace(/['-]+$/, ""))
    .filter((w) => w.length > 1 && !STOP.has(w));
  const unique = [...new Set(words)].slice(0, 16);
  if (unique.length === 0) return null;
  return unique.map((w) => `"${w.replace(/"/g, "")}"`).join(" OR ");
}

export class NotesIndex {
  private readonly db: Db;
  private readonly root: string;
  private watcher: FSWatcher | null = null;
  private timers = new Map<string, NodeJS.Timeout>();

  constructor(db: Db, root: string) {
    this.db = db;
    this.root = root;
  }

  /** Brings the index in line with the folder. Returns counts. */
  async rebuild(): Promise<{ indexed: number; removed: number; total: number }> {
    const seen = new Set<string>();
    let indexed = 0;
    for await (const rel of this.walk("")) {
      seen.add(rel);
      if (await this.indexFile(rel)) indexed++;
    }
    let removed = 0;
    for (const r of this.db.prepare("SELECT path FROM brain_files").all()) {
      const p = String(r.path);
      if (!seen.has(p)) {
        this.remove(p);
        removed++;
      }
    }
    return { indexed, removed, total: seen.size };
  }

  private async *walk(dir: string): AsyncGenerator<string> {
    let entries;
    try {
      entries = await readdir(join(this.root, dir), { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      const rel = dir ? `${dir}/${e.name}` : e.name;
      if (e.name.startsWith(".")) continue;
      if (e.isDirectory()) {
        if (!dir && EXCLUDED_TOP.has(e.name)) continue;
        yield* this.walk(rel);
      } else if (e.isFile() && isIndexable(rel)) {
        yield rel;
      }
    }
  }

  /** (Re)indexes one file if it changed. True when it was (re)indexed. */
  async indexFile(rel: string): Promise<boolean> {
    if (!isIndexable(rel)) return false;
    const abs = join(this.root, ...rel.split("/"));
    let st;
    try {
      st = await stat(abs);
    } catch {
      this.remove(rel);
      return false;
    }
    const known = this.db.prepare("SELECT mtime_ms, size FROM brain_files WHERE path = ?").get(rel);
    if (known && Number(known.mtime_ms) === st.mtimeMs && Number(known.size) === st.size) return false;
    if (st.size > MAX_INDEXED_BYTES) return false;
    const text = await readFile(abs, "utf8");
    const title = noteTitle(rel, text);
    this.db.exec("BEGIN");
    try {
      this.db.prepare("DELETE FROM brain_fts WHERE path = ?").run(rel);
      this.db.prepare("INSERT INTO brain_fts (path, title, body) VALUES (?, ?, ?)").run(rel, title, text);
      this.db.prepare("INSERT OR REPLACE INTO brain_files (path, mtime_ms, size) VALUES (?, ?, ?)").run(rel, st.mtimeMs, st.size);
      this.db.exec("COMMIT");
    } catch (e) {
      this.db.exec("ROLLBACK");
      throw e;
    }
    return true;
  }

  remove(rel: string): void {
    this.db.prepare("DELETE FROM brain_fts WHERE path = ?").run(rel);
    this.db.prepare("DELETE FROM brain_files WHERE path = ?").run(rel);
  }

  search(text: string, k = 5): SearchHit[] {
    const q = toFtsQuery(text);
    if (!q || k <= 0) return [];
    const hits = this.db
      .prepare(
        `SELECT path, title, snippet(brain_fts, 2, '', '', ' … ', 24) AS snip, bm25(brain_fts, 0, 4.0, 1.0) AS score
         FROM brain_fts WHERE brain_fts MATCH ? ORDER BY score LIMIT ?`,
      )
      .all(q, k * 4)
      .map((r) => ({ path: String(r.path), title: String(r.title), snippet: String(r.snip), score: Number(r.score) }));
    // The user's own notes come before old harvests filed in Inbox/: a harvest
    // repeats the words of the task, so it outranks the note it was built from,
    // and a crew that only sees the harvest can't check facts at the source.
    const source = hits.filter((h) => !isHarvest(h.path));
    return [...source, ...hits.filter((h) => isHarvest(h.path))].slice(0, k);
  }

  count(): number {
    return Number(this.db.prepare("SELECT COUNT(*) AS c FROM brain_files").get()!.c);
  }

  /** Watches the folder and keeps the index current. Changes are debounced per file. */
  watch(onChange?: (rel: string) => void): void {
    if (this.watcher) return;
    this.watcher = watch(this.root, {
      ignoreInitial: true,
      ignored: (p: string) => {
        const rel = relative(this.root, p).split(sep).join("/");
        if (!rel) return false;
        const parts = rel.split("/");
        return parts.some((x) => x.startsWith(".")) || EXCLUDED_TOP.has(parts[0]!);
      },
      awaitWriteFinish: { stabilityThreshold: 200, pollInterval: 50 },
    });
    const touch = (p: string) => {
      const rel = relative(this.root, p).split(sep).join("/");
      if (!isIndexable(rel)) return;
      clearTimeout(this.timers.get(rel));
      this.timers.set(
        rel,
        setTimeout(() => {
          this.timers.delete(rel);
          this.indexFile(rel)
            .then(() => onChange?.(rel))
            .catch(() => {});
        }, 100),
      );
    };
    this.watcher.on("add", touch).on("change", touch).on("unlink", touch);
  }

  /** Resolves once the watcher is ready (tests). */
  async ready(): Promise<void> {
    if (!this.watcher) return;
    await new Promise<void>((r) => this.watcher!.once("ready", () => r()));
  }

  async close(): Promise<void> {
    for (const t of this.timers.values()) clearTimeout(t);
    this.timers.clear();
    await this.watcher?.close();
    this.watcher = null;
  }
}
