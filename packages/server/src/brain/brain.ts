/**
 * The Brain (design §9.4): a folder of markdown notes the user owns.
 *
 * Agents never write files; this service does, under three rules:
 *  1. Writes land only in Jobs/, Inbox/ and Daily/ (starter files in Farm/ and
 *     Hands/ are created once, only when missing).
 *  2. Existing files are never overwritten: a numeric suffix is added. The one
 *     exception is a file the engine generates and owns (`_board.md`, or an
 *     artifact left behind by an interrupted run), which is replaced atomically.
 *  3. Every write is atomic: content goes to a temp file in the same folder and
 *     is then linked into place, so a reader never sees half a file.
 */
import { createHash, randomBytes } from "node:crypto";
import { constants } from "node:fs";
import { appendFile, copyFile, link, lstat, mkdir, readFile, readdir, realpath, rename, unlink, writeFile } from "node:fs/promises";
import { basename, dirname, extname, isAbsolute, join, posix, relative, resolve, sep } from "node:path";

export const BRAIN_FOLDERS = ["Farm", "Hands", "Jobs", "Blueprints", "Daily", "Inbox"] as const;
const WRITABLE = new Set(["Jobs", "Inbox", "Daily"]);
const SEEDABLE = new Set(["Farm", "Hands"]);

export class BrainPathError extends Error {
  constructor(msg: string) {
    super(msg);
    this.name = "BrainPathError";
  }
}

export const sha256 = (s: string) => createHash("sha256").update(s, "utf8").digest("hex");

/** Brain-relative path with forward slashes; rejects absolute paths and `..`. */
export function normalizeRel(rel: string): string {
  if (!rel || isAbsolute(rel) || /^[a-zA-Z]:/.test(rel) || rel.startsWith("\\\\")) throw new BrainPathError(`Not a Brain-relative path: ${rel}`);
  const parts = rel.replace(/\\/g, "/").split("/").filter((p) => p !== "" && p !== ".");
  if (parts.length === 0 || parts.some((p) => p === "..")) throw new BrainPathError(`Path leaves the Brain: ${rel}`);
  if (parts.some((p) => /[<>:"|?*]/.test(p) || [...p].some((c) => c.charCodeAt(0) < 32))) throw new BrainPathError(`Path has characters Windows cannot store: ${rel}`);
  return parts.join("/");
}

export class Brain {
  readonly root: string;
  private realRoot: string | null = null;

  constructor(root: string) {
    this.root = resolve(root);
  }

  async ensureLayout(): Promise<void> {
    await mkdir(this.root, { recursive: true });
    for (const f of BRAIN_FOLDERS) await mkdir(join(this.root, f), { recursive: true });
    this.realRoot = await realpath(this.root);
  }

  /** Absolute path for a Brain-relative one, after checking it cannot escape (including through links). */
  async abs(rel: string): Promise<string> {
    const clean = normalizeRel(rel);
    const target = join(this.root, ...clean.split("/"));
    const realRoot = this.realRoot ?? (this.realRoot = await realpath(this.root));
    // The nearest existing ancestor must resolve inside the Brain.
    let probe = dirname(target);
    for (;;) {
      try {
        const real = await realpath(probe);
        const r = relative(realRoot, real);
        if (r.startsWith("..") || isAbsolute(r)) throw new BrainPathError(`Path resolves outside the Brain: ${rel}`);
        break;
      } catch (e) {
        if (e instanceof BrainPathError) throw e;
        const up = dirname(probe);
        if (up === probe) throw new BrainPathError(`Path resolves outside the Brain: ${rel}`);
        probe = up;
      }
    }
    // A link at the target itself is never followed for writes.
    try {
      if ((await lstat(target)).isSymbolicLink()) throw new BrainPathError(`Refusing to write through a link: ${rel}`);
    } catch (e) {
      if (e instanceof BrainPathError) throw e;
    }
    return target;
  }

  toRel(absPath: string): string {
    return relative(this.root, absPath).split(sep).join("/");
  }

  private zone(rel: string): string {
    return normalizeRel(rel).split("/")[0]!;
  }

  private assertWritable(rel: string): void {
    const z = this.zone(rel);
    if (!WRITABLE.has(z)) throw new BrainPathError(`The farm only writes to Jobs/, Inbox/ and Daily/, not ${z}/`);
  }

  async read(rel: string): Promise<string> {
    return readFile(await this.abs(rel), "utf8");
  }

  async exists(rel: string): Promise<boolean> {
    try {
      await lstat(await this.abs(rel));
      return true;
    } catch (e) {
      if (e instanceof BrainPathError) throw e;
      return false;
    }
  }

  /**
   * Creates a new file. Never overwrites: on a clash, `name-2.md`, `name-3.md`...
   * Returns the Brain-relative path actually written.
   */
  async writeNew(rel: string, content: string): Promise<string> {
    this.assertWritable(rel);
    return this.create(normalizeRel(rel), content);
  }

  /** Writes a starter file in Farm/ or Hands/ only when it does not exist yet. */
  async seedFile(rel: string, content: string): Promise<boolean> {
    const clean = normalizeRel(rel);
    if (!SEEDABLE.has(this.zone(clean))) throw new BrainPathError(`Starter files go in Farm/ or Hands/, not ${clean}`);
    if (await this.exists(clean)) return false;
    const target = await this.abs(clean);
    await mkdir(dirname(target), { recursive: true });
    return this.placeExclusive(target, content);
  }

  /**
   * Replaces a file the engine owns (a job's `_board.md`, or an artifact an
   * interrupted run left behind and no record claims). Only inside Jobs/.
   */
  async replaceOwned(rel: string, content: string): Promise<string> {
    const clean = normalizeRel(rel);
    if (this.zone(clean) !== "Jobs") throw new BrainPathError(`Only files inside Jobs/ can be replaced: ${clean}`);
    const target = await this.abs(clean);
    await mkdir(dirname(target), { recursive: true });
    const tmp = this.tmpName(target);
    await writeFile(tmp, content, { encoding: "utf8", flag: "wx" });
    await rename(tmp, target);
    return clean;
  }

  /** Appends a line to a Daily/ note, creating it if needed. */
  async appendLine(rel: string, line: string, header?: string): Promise<string> {
    const clean = normalizeRel(rel);
    if (this.zone(clean) !== "Daily") throw new BrainPathError(`Only Daily/ notes are appended to: ${clean}`);
    const target = await this.abs(clean);
    await mkdir(dirname(target), { recursive: true });
    if (!(await this.exists(clean)) && header) await this.placeExclusive(target, header.endsWith("\n") ? header : `${header}\n`);
    await appendFile(target, line.endsWith("\n") ? line : `${line}\n`, "utf8");
    return clean;
  }

  /**
   * Saved Blueprints (§9.4: `Blueprints/<id>.json`). Tilth owns these files:
   * saving a Blueprint again replaces its file atomically. Only top-level
   * `.json` files with slug names, nothing else in Blueprints/.
   */
  async writeBlueprint(id: string, content: string): Promise<string> {
    const clean = normalizeRel(`Blueprints/${blueprintFile(id)}`);
    const target = await this.abs(clean);
    await mkdir(dirname(target), { recursive: true });
    const tmp = this.tmpName(target);
    await writeFile(tmp, content, { encoding: "utf8", flag: "wx" });
    await rename(tmp, target);
    return clean;
  }

  /** The saved Blueprint files, as `{ id, text }`; unreadable files are skipped. */
  async readBlueprints(): Promise<{ id: string; text: string }[]> {
    const dir = await this.abs("Blueprints");
    let names: string[];
    try {
      names = await readdir(dir);
    } catch {
      return [];
    }
    const out: { id: string; text: string }[] = [];
    for (const name of names.sort()) {
      const m = /^([a-z][a-z0-9_-]{0,63})\.json$/.exec(name);
      if (!m) continue;
      try {
        out.push({ id: m[1]!, text: await this.read(`Blueprints/${name}`) }); // read() refuses links
      } catch {
        /* skip */
      }
    }
    return out;
  }

  /** Removing a saved Blueprint moves its file to `Blueprints/_removed/`, so nothing the user made is ever destroyed. */
  async retireBlueprint(id: string, stamp: string): Promise<string> {
    const from = await this.abs(`Blueprints/${blueprintFile(id)}`);
    const rel = normalizeRel(`Blueprints/_removed/${id}-${stamp.replace(/[^0-9A-Za-z-]/g, "")}.json`);
    const to = await this.abs(rel);
    await mkdir(dirname(to), { recursive: true });
    await rename(from, to);
    return rel;
  }

  /** Creates a folder under Jobs/; a clash gets a numeric suffix. Returns its relative path. */
  async createJobFolder(name: string): Promise<string> {
    for (let i = 1; i < 1000; i++) {
      const rel = normalizeRel(`Jobs/${i === 1 ? name : `${name}-${i}`}`);
      const target = await this.abs(rel);
      try {
        await mkdir(target);
        return rel;
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
      }
    }
    throw new Error(`Could not create a job folder for ${name}`);
  }

  private async create(clean: string, content: string): Promise<string> {
    const ext = extname(clean);
    const stem = clean.slice(0, clean.length - ext.length);
    for (let i = 1; i < 1000; i++) {
      const rel = i === 1 ? clean : `${stem}-${i}${ext}`;
      const target = await this.abs(rel);
      await mkdir(dirname(target), { recursive: true });
      if (await this.placeExclusive(target, content)) return rel;
    }
    throw new Error(`Too many files named like ${clean}`);
  }

  /** Atomically creates target with content; false if it already exists. */
  private async placeExclusive(target: string, content: string): Promise<boolean> {
    const tmp = this.tmpName(target);
    await writeFile(tmp, content, { encoding: "utf8", flag: "wx" });
    try {
      try {
        await link(tmp, target);
        return true;
      } catch (e) {
        const code = (e as NodeJS.ErrnoException).code;
        if (code === "EEXIST") return false;
        // Some drives (FAT, some network shares) have no hard links.
        if (code === "EPERM" || code === "ENOTSUP" || code === "EXDEV" || code === "ENOSYS") {
          try {
            await copyFile(tmp, target, constants.COPYFILE_EXCL);
            return true;
          } catch (e2) {
            if ((e2 as NodeJS.ErrnoException).code === "EEXIST") return false;
            throw e2;
          }
        }
        throw e;
      }
    } finally {
      await unlink(tmp).catch(() => {});
    }
  }

  private tmpName(target: string): string {
    return join(dirname(target), `.${basename(target)}.${randomBytes(4).toString("hex")}.tmp`);
  }
}

/** `Blueprints/<id>.json`, for a slug id only. */
export function blueprintFile(id: string): string {
  if (!/^[a-z][a-z0-9_-]{0,63}$/.test(id)) throw new BrainPathError(`Not a Blueprint id: ${id}`);
  return `${id}.json`;
}

/** A Brain-relative path joined with posix rules. */
export const brainJoin = (...parts: string[]) => normalizeRel(posix.join(...parts));
