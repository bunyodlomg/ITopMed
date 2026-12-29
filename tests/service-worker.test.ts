import fs from "node:fs";
import vm from "node:vm";
import { describe, expect, it, vi } from "vitest";

/** public/sw.js: when is a copy saved on the device shown instead of the server's answer? */

type Handler = (e: unknown) => void;

function worker(fetchImpl: () => Promise<Response>) {
  const on: Record<string, Handler> = {};
  const timers: { ms: number; run: () => void }[] = [];
  const ctx = vm.createContext({
    URL, Response, Promise, Date, Error, TextEncoder, TextDecoder, crypto, console,
    // Time only moves when the test says so.
    setTimeout: (run: () => void, ms: number) => void timers.push({ ms, run }),
    fetch: vi.fn(fetchImpl),
    caches: { open: async () => ({ match: async () => undefined, put: async () => undefined, keys: async () => [] }), match: async () => new Response("offline page") },
    self: { location: new URL("https://clinic.test/sw.js"), navigator: {}, addEventListener: (t: string, h: Handler) => (on[t] = h) },
  });
  vm.runInContext(fs.readFileSync("public/sw.js", "utf8"), ctx);
  // Storage is replaced: one saved copy of every page.
  vm.runInContext(`savedPage = async () => ({ storedAt: 1 }); storePage = async () => undefined; pageResponse = async (row, slow) => new Response(slow ? "copy:slow" : "copy:down");`, ctx);
  const flush = async () => {
    for (let i = 0; i < 30; i++) await Promise.resolve();
    await new Promise((r) => setImmediate(r));
  };
  return {
    fetch: ctx.fetch as ReturnType<typeof vi.fn>,
    /** Lets every wait of at most `ms` end. */
    async pass(ms: number) {
      await flush();
      for (const t of timers.splice(0)) if (t.ms <= ms) t.run(); else timers.push(t);
      await flush();
    },
    open(path: string, rsc = false) {
      let answer: Promise<Response> | undefined;
      const headers = new Headers(rsc ? { rsc: "1" } : {});
      on.fetch!({ request: { url: `https://clinic.test${path}`, method: "GET", mode: rsc ? "cors" : "navigate", headers }, preloadResponse: Promise.resolve(undefined), waitUntil: () => undefined, respondWith: (p: Promise<Response>) => (answer = p) });
      return answer!;
    },
  };
}

const down = () => Promise.reject(new TypeError("Failed to fetch"));

describe("service worker: slow is not offline", () => {
  it("waits for a server that answers late", async () => {
    let answer!: (r: Response) => void;
    const w = worker(() => new Promise((r) => (answer = r)));
    const page = w.open("/c/demo/patients");
    await w.pass(9_000);
    answer(new Response("live"));
    expect(await (await page).text()).toBe("live");
  });

  it("shows a copy marked as slow, not as down, when the answer takes very long", async () => {
    const w = worker(() => new Promise(() => undefined));
    const page = w.open("/c/demo/patients");
    await w.pass(10_000);
    await w.pass(0);
    expect(await (await page).text()).toBe("copy:slow");
  });

  it("tries a dropped connection again, for pages and for menu navigation", async () => {
    for (const rsc of [false, true]) {
      let n = 0;
      const w = worker(() => (n++ === 0 ? down() : Promise.resolve(new Response("live"))));
      const page = w.open("/c/demo/patients", rsc);
      await w.pass(400);
      expect(await (await page).text()).toBe("live");
      expect(w.fetch).toHaveBeenCalledTimes(2);
    }
  });

  it("shows the saved copy when the server cannot be reached", async () => {
    const w = worker(down);
    const page = w.open("/c/demo/patients");
    await w.pass(400);
    expect(await (await page).text()).toBe("copy:down");
  });

  it("never fails slow menu navigation (that would load the whole page again)", async () => {
    let answer!: (r: Response) => void;
    const w = worker(() => new Promise((r) => (answer = r)));
    const data = w.open("/c/demo/patients", true);
    await w.pass(60_000);
    answer(new Response("data"));
    expect(await (await data).text()).toBe("data");
  });
});
