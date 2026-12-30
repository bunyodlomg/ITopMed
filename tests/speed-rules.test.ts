import fs from "node:fs";
import path from "node:path";
import { PassThrough } from "node:stream";
import zlib from "node:zlib";
import { describe, expect, it } from "vitest";
import { installGentleFlush } from "@/server/gentle-flush";

/** Rules that keep the app fast; the times themselves are measured by `npm run speed` and `npm run bench`. */

const pages = (dir: string): string[] =>
  fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? pages(path.join(dir, e.name)) : e.name === "page.tsx" ? [path.join(dir, e.name)] : []));

describe("screens kept in memory", () => {
  const kept = pages("src/app").filter((f) => fs.readFileSync(f, "utf8").includes("unstable_dynamicStaleTime"));
  const name = (f: string) => path.relative("src/app/c/[slug]", path.dirname(f)).replaceAll("\\", "/");

  it("always bring themselves up to date", () => {
    expect(kept.length).toBeGreaterThan(15);
    for (const f of kept) {
      const main = fs.readFileSync(f, "utf8").split("export default async function")[1]!;
      expect(main.match(/<Fresh \/>|<LiveFresh seconds=/g)?.length ?? 0, f).toBe(1);
    }
  });

  it("are lists only: never a record, a payment screen, or settings (an old copy could be typed over newer data)", () => {
    const never = /\[|^(desk|checkout|cash|settings|integrations|facilities|inventory|expenses|payouts|payment-plans|setup|dispensary|audit)(\/|$)|\/(new|edit|import)$/;
    expect(kept.map(name).filter((n) => never.test(n))).toEqual([]);
  });
});

describe("compression of streamed pages", () => {
  const rows = Array.from({ length: 120 }, (_, i) => `${i}:["$","li",null,{"className":"grid gap-3 px-5 py-3.5 sm:grid-cols-[72px_1fr_auto] sm:items-center","children":["$","p",null,{"className":"font-medium text-text-2","children":"Sintetik ${(i * 7919) % 1000}"}]}]\n`);

  /** Like Next.js: write a row, flush, write a row, flush… */
  async function send(pause: number) {
    const gzip = zlib.createGzip();
    const out = gzip.pipe(new PassThrough());
    const chunks: Buffer[] = [];
    out.on("data", (b: Buffer) => chunks.push(b));
    let early = 0;
    for (const [i, r] of rows.entries()) {
      gzip.write(r);
      gzip.flush();
      if (i === 60 && pause) {
        await new Promise((done) => setTimeout(done, pause));
        early = Buffer.concat(chunks).length;
      }
    }
    gzip.end();
    await new Promise((done) => out.on("end", done));
    return { bytes: Buffer.concat(chunks), early };
  }

  it("does not start again at every row, and still sends what is ready", async () => {
    const best = zlib.gzipSync(rows.join("")).length;
    installGentleFlush();
    installGentleFlush(); // twice is the same as once
    const { bytes, early } = await send(100);
    expect(zlib.gunzipSync(bytes).toString()).toBe(rows.join(""));
    expect(bytes.length).toBeLessThan(best * 1.3);
    expect(early).toBeGreaterThan(100);
  });
});
