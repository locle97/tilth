import { mkdirSync, readdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { Brain, BrainPathError, normalizeRel } from "../src/brain/brain.ts";
import { NotesIndex, isIndexable, noteTitle, toFtsQuery } from "../src/brain/notes-index.ts";
import { Store } from "../src/db/store.ts";
import { tempDir, until } from "./farm-helpers.ts";

async function brain() {
  const dir = tempDir();
  const b = new Brain(join(dir, "Brain"));
  await b.ensureLayout();
  return { dir, b };
}

describe("Brain safe writes", () => {
  it("creates the folder layout", async () => {
    const { b } = await brain();
    expect(readdirSync(b.root).sort()).toEqual(["Blueprints", "Daily", "Farm", "Hands", "Inbox", "Jobs"]);
  });

  it.each(["../escape.md", "Jobs/../../x.md", "/etc/passwd", "C:\\Windows\\x.md", "\\\\server\\share\\x.md", "Jobs/a:b.md", ""])("rejects %j", (p) => {
    expect(() => normalizeRel(p)).toThrow(BrainPathError);
  });

  it("normalises Windows separators", () => {
    expect(normalizeRel("Jobs\\2026-12-09-x\\plot.md")).toBe("Jobs/2026-12-09-x/plot.md");
  });

  it("never overwrites: a clash gets a numeric suffix", async () => {
    const { b } = await brain();
    expect(await b.writeNew("Inbox/note.md", "one")).toBe("Inbox/note.md");
    expect(await b.writeNew("Inbox/note.md", "two")).toBe("Inbox/note-2.md");
    expect(await b.writeNew("Inbox/note.md", "three")).toBe("Inbox/note-3.md");
    expect(await b.read("Inbox/note.md")).toBe("one");
    // No temp files left behind.
    expect(readdirSync(join(b.root, "Inbox")).sort()).toEqual(["note-2.md", "note-3.md", "note.md"]);
  });

  it("writes only to Jobs/, Inbox/ and Daily/", async () => {
    const { b } = await brain();
    await expect(b.writeNew("Farm/rules.md", "x")).rejects.toThrow(/only writes to/);
    await expect(b.writeNew("my-notes.md", "x")).rejects.toThrow(/only writes to/);
    await expect(b.writeNew("Hands/wren.md", "x")).rejects.toThrow(/only writes to/);
    await expect(b.replaceOwned("Inbox/x.md", "x")).rejects.toThrow(/Only files inside Jobs/);
    await expect(b.appendLine("Inbox/x.md", "x")).rejects.toThrow(/Only Daily/);
  });

  it("seeds starter files only when missing", async () => {
    const { b } = await brain();
    expect(await b.seedFile("Hands/wren.md", "starter")).toBe(true);
    writeFileSync(join(b.root, "Hands", "wren.md"), "my edits");
    expect(await b.seedFile("Hands/wren.md", "starter")).toBe(false);
    expect(await b.read("Hands/wren.md")).toBe("my edits");
  });

  it("refuses to write through a link that leaves the Brain", async () => {
    const { dir, b } = await brain();
    const outside = join(dir, "outside");
    mkdirSync(outside);
    try {
      symlinkSync(outside, join(b.root, "Jobs", "sneaky"), "junction");
    } catch {
      return; // no symlink permission (Windows without developer mode)
    }
    await expect(b.writeNew("Jobs/sneaky/x.md", "x")).rejects.toThrow(/outside the Brain/);
    expect(readdirSync(outside)).toEqual([]);
  });

  it("appends to Daily notes with a header the first time", async () => {
    const { b } = await brain();
    await b.appendLine("Daily/2026-12-09.md", "- one", "# 2026-12-09");
    await b.appendLine("Daily/2026-12-09.md", "- two", "# 2026-12-09");
    expect(await b.read("Daily/2026-12-09.md")).toBe("# 2026-12-09\n- one\n- two\n");
  });

  it("job folders get a suffix on a clash", async () => {
    const { b } = await brain();
    expect(await b.createJobFolder("2026-12-09-x")).toBe("Jobs/2026-12-09-x");
    expect(await b.createJobFolder("2026-12-09-x")).toBe("Jobs/2026-12-09-x-2");
  });
});

describe("notes index", () => {
  it("indexes the user's notes but not Jobs/, Hands/ or dot-folders", async () => {
    const { dir, b } = await brain();
    writeFileSync(join(b.root, "garden.md"), "# Garden plan\n\nPlant garlic in October.");
    mkdirSync(join(b.root, "Projects"));
    writeFileSync(join(b.root, "Projects", "launch.md"), "---\ntitle: Launch plan\n---\nGarlic festival launch.");
    writeFileSync(join(b.root, "Hands", "wren.md"), "garlic");
    mkdirSync(join(b.root, "Jobs", "x"));
    writeFileSync(join(b.root, "Jobs", "x", "plot.md"), "garlic");
    mkdirSync(join(b.root, ".obsidian"));
    writeFileSync(join(b.root, ".obsidian", "a.md"), "garlic");
    const store = new Store(join(dir, "t.db"));
    const index = new NotesIndex(store.db, b.root);
    expect((await index.rebuild()).total).toBe(2);
    const hits = index.search("when should I plant garlic?");
    expect(hits.map((h) => h.path)).toEqual(["garden.md", "Projects/launch.md"]);
    expect(hits[1]!.title).toBe("Launch plan");
    // Unchanged files are skipped on the next rebuild.
    expect((await index.rebuild()).indexed).toBe(0);
    store.close();
  });

  it("picks up new, changed and deleted notes through the watcher", async () => {
    const { dir, b } = await brain();
    const store = new Store(join(dir, "t.db"));
    const index = new NotesIndex(store.db, b.root);
    await index.rebuild();
    index.watch();
    await index.ready();
    writeFileSync(join(b.root, "beets.md"), "# Beets\n\nBeetroot likes cool weather.");
    await until(() => index.search("beetroot").length === 1, 5000);
    const { unlinkSync } = await import("node:fs");
    unlinkSync(join(b.root, "beets.md"));
    await until(() => index.search("beetroot").length === 0, 5000);
    await index.close();
    store.close();
  });

  it("ranks the user's own notes above old harvests in Inbox/", async () => {
    const { dir, b } = await brain();
    mkdirSync(join(b.root, "Notes"));
    writeFileSync(join(b.root, "Notes", "crop-rotation.md"), "# Crop rotation\n\nFour beds in a cycle.");
    mkdirSync(join(b.root, "Inbox"), { recursive: true });
    for (const n of [1, 2, 3]) writeFileSync(join(b.root, "Inbox", `h${n}.md`), "# Crop rotation soil health\n\nCrop rotation helps soil health. Crop rotation again.");
    const store = new Store(join(dir, "t.db"));
    const index = new NotesIndex(store.db, b.root);
    await index.rebuild();
    const hits = index.search("why crop rotation helps soil health", 2);
    expect(hits[0]!.path).toBe("Notes/crop-rotation.md");
    expect(hits).toHaveLength(2);
    store.close();
  });

  it("builds safe FTS queries from free text", () => {
    expect(toFtsQuery('What do I know about "crop" rotation? OR NOT NEAR(')).toBe('"crop" OR "rotation" OR "not" OR "near"');
    expect(toFtsQuery("the and of")).toBeNull();
    expect(toFtsQuery("Tóm tắt ghi chú về đất")).toContain('"tóm"');
  });

  it("titles and indexability", () => {
    expect(noteTitle("a/b.md", "# Heading\n")).toBe("Heading");
    expect(noteTitle("a/b.md", "no heading")).toBe("b");
    expect(isIndexable("Jobs/x/plot.md")).toBe(false);
    expect(isIndexable("Inbox/x.md")).toBe(true);
    expect(isIndexable("Farm/rules.md")).toBe(false);
    expect(isIndexable("Farm/about-me.md")).toBe(true);
    expect(isIndexable("x.txt")).toBe(false);
  });
});
