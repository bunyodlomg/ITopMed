import zlib from "node:zlib";

/** Rows of a page that arrive within this time leave together. */
const TOGETHER_MS = 8;

/**
 * Next.js streams a page row by row and, through its compression middleware, calls `flush()` on the gzip
 * stream after every row. Node's default is a FULL flush: the compressor forgets everything it has seen, a
 * hundred times per answer, so menu navigation and background refreshes travelled 5-6 times larger than
 * needed (105 KB instead of 18 KB for the queue screen). Here a plain `flush()` keeps what was learned
 * (Z_SYNC_FLUSH) and rows a few milliseconds apart share one flush; the page is still streamed.
 * Installed once at server start (src/instrumentation.ts); `npm run speed` watches the sizes.
 */
export function installGentleFlush() {
  for (const proto of [zlib.Gzip.prototype, zlib.Deflate.prototype] as unknown as Flushable[]) {
    const flush = proto.flush;
    if (flush.name === "gentleFlush") continue;
    const waiting = new WeakSet<Flushable>();
    proto.flush = function gentleFlush(this: Flushable, kind?: number | (() => void), callback?: () => void) {
      if (kind !== undefined || callback) return flush.call(this, kind, callback);
      if (waiting.has(this)) return;
      waiting.add(this);
      setTimeout(() => {
        waiting.delete(this);
        // Ended meanwhile: the end sent everything.
        if (!this.destroyed && !this.writableEnded) flush.call(this, zlib.constants.Z_SYNC_FLUSH);
      }, TOGETHER_MS);
    };
  }
}

interface Flushable {
  destroyed: boolean;
  writableEnded: boolean;
  flush(kind?: number | (() => void), callback?: () => void): void;
}
