/** Small helpers shared by the engine, the board and Accept. */

export class FarmError extends Error {
  readonly status: number;
  constructor(status: number, msg: string) {
    super(msg);
    this.status = status;
    this.name = "FarmError";
  }
}

/** Local calendar date, YYYY-MM-DD. */
export function localDate(d: Date): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

/** "Summarise what I know about crop rotation!" → "summarise-what-i-know-about-crop". */
export function slugify(text: string, maxWords = 6, maxLen = 48): string {
  const words = text
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/đ/gi, "d")
    .toLowerCase()
    .match(/[a-z0-9]+/g);
  let slug = (words ?? []).slice(0, maxWords).join("-");
  if (slug.length > maxLen) slug = slug.slice(0, maxLen).replace(/-[^-]*$/, "") || slug.slice(0, maxLen);
  return slug || "job";
}

export function frontMatter(fields: Record<string, string | number | boolean>): string {
  const lines = Object.entries(fields).map(([k, v]) => `${k}: ${typeof v === "number" || typeof v === "boolean" ? v : JSON.stringify(v)}`);
  return `---\n${lines.join("\n")}\n---\n\n`;
}

export const stripFrontMatter = (s: string) => s.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n\r?\n?/, "");
export const wordCount = (s: string) => (s.match(/\S+/g) ?? []).length;
export const firstWords = (s: string, n: number) => {
  const w = s.match(/\S+/g) ?? [];
  return w.slice(0, n).join(" ") + (w.length > n ? " …" : "");
};

/** A counting semaphore: at most `n` holders at once, first come first served. */
export class Semaphore {
  private active = 0;
  private readonly queue: (() => void)[] = [];
  constructor(private readonly n: number) {}
  async acquire(): Promise<() => void> {
    // A released slot is handed straight to the next waiter, so the count never overshoots.
    if (this.active >= this.n) await new Promise<void>((r) => this.queue.push(r));
    else this.active++;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      const next = this.queue.shift();
      if (next) next();
      else this.active--;
    };
  }
}
