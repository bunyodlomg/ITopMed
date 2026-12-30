/*
 * ITop Med service worker — the installed app keeps working without internet.
 *
 * 1. Static assets (hashed Next.js bundles, fonts, icons, clinic logos) are
 *    cached and served from the device: the app starts instantly.
 * 2. Clinic workspace pages (/c/<slug>/…) are network-first. Every page that
 *    arrives is also kept ENCRYPTED on the device (AES-GCM, the same
 *    non-extractable device key as the offline outbox, IndexedDB "pages").
 *    When the server cannot be reached (tried twice), the last copy is shown,
 *    marked with when it was saved (<meta name="itm-cached-at">). A slow answer
 *    is waited for: only after NAV_TIMEOUT_MS is the copy shown meanwhile, marked
 *    <meta name="itm-slow"> - slow is never reported as "no connection".
 * 3. In the background the main screens of the signed-in user are fetched
 *    ("warm-up"), with every script they need, so they open offline even if
 *    they were never visited on this device.
 *
 * PRIVACY: page copies belong to one user in one clinic (the owner hash the
 * clinic layout writes into <meta name="itm-owner">). Only the owner the app
 * last confirmed online can open them; they expire after 3 days; and all of
 * them are deleted as soon as a sign-in page is requested (sign-out, session
 * ended, another user). Forms sent offline are kept by the page itself in the
 * encrypted outbox (src/lib/offline/outbox.ts) and replayed when back online.
 * Keep the IndexedDB layout in step with src/lib/offline/outbox.ts.
 */
// Never rename: every file in it is named by its content (or refreshed on install), and a new name would make
// every clinic download the whole program again after an update.
const CACHE = "itm-static-v9";
const OFFLINE_URL = "/offline.html";
const PRECACHE = [OFFLINE_URL, "/icons/icon-192.png", "/icons/icon-512.png"]; // small things only: this download competes with the first sign-in
const STATIC = /^\/(_next\/static\/|icons\/|brand\/|fonts\/|manifest\.webmanifest$|offline\.html$|icon\.png$|apple-icon\.png$|favicon)/;
const LOGO = /^\/c\/[^/]+\/logo$/;
/** Clinic workspace pages that may be kept (not files, prints of documents or API routes). */
const PAGE = /^\/c\/[^/]+(\/(?!.*\/(files|download|pdf)(\/|$))[^.]*)?$/;
const SIGN_IN = /^\/(admin\/)?login(\/|$)/;

const DB = "itm-offline";
const DB_VERSION = 2;
const PAGE_TTL_MS = 3 * 24 * 60 * 60 * 1000;
const MAX_PAGES = 150;
const MAX_STATIC = 800;
/** How long a navigation waits for a slow server before a saved copy is shown meanwhile. */
const NAV_TIMEOUT_MS = 4_000;
/** The same just after the server could not be reached at all. */
const DOWN_TIMEOUT_MS = 2500;
const DOWN_FOR_MS = 10_000;
const RETRY_AFTER_MS = 400;
const WARM_EVERY_MS = 2 * 60 * 60 * 1000;
/** Background screens wait for this much quiet: the person's own requests go first. */
const QUIET_MS = 2500;
/** ...but the whole list is given up after this (tried again at the next opening of the app). */
const WARM_MAX_MS = 4 * 60 * 1000;

// ───────────── IndexedDB (same layout as src/lib/offline/outbox.ts) ─────────────

let dbPromise = null;
function openDb() {
  dbPromise ??= new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, DB_VERSION);
    req.onupgradeneeded = () => {
      const d = req.result;
      if (!d.objectStoreNames.contains("outbox")) d.createObjectStore("outbox", { keyPath: "id" }).createIndex("owner", "owner");
      if (!d.objectStoreNames.contains("keys")) d.createObjectStore("keys");
      if (!d.objectStoreNames.contains("pages")) d.createObjectStore("pages", { keyPath: "url" }).createIndex("storedAt", "storedAt");
      if (!d.objectStoreNames.contains("meta")) d.createObjectStore("meta");
    };
    req.onsuccess = () => {
      const d = req.result;
      d.onversionchange = () => {
        d.close();
        dbPromise = null;
      };
      resolve(d);
    };
    req.onerror = () => {
      dbPromise = null;
      reject(req.error);
    };
  });
  return dbPromise;
}

/** Never let storage hold up a page: give up after `ms`. */
function within(promise, ms, fallback) {
  return Promise.race([promise, new Promise((r) => setTimeout(() => r(fallback), ms))]).catch(() => fallback);
}

function run(store, mode, fn) {
  return openDb().then(
    (d) =>
      new Promise((resolve, reject) => {
        const t = d.transaction(store, mode);
        const req = fn(t.objectStore(store));
        t.oncomplete = () => resolve(req ? req.result : undefined);
        t.onerror = () => reject(t.error);
        t.onabort = () => reject(t.error);
      }),
  );
}

const getMeta = (k) => run("meta", "readonly", (s) => s.get(k));
const setMeta = (k, v) => run("meta", "readwrite", (s) => s.put(v, k));

async function deviceKey() {
  const existing = await run("keys", "readonly", (s) => s.get("k"));
  if (existing) return existing;
  const key = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
  await run("keys", "readwrite", (s) => s.add(key, "k")).catch(() => {}); // another context won the race
  return run("keys", "readonly", (s) => s.get("k"));
}

// ───────────── page copies ─────────────

function pageKey(url) {
  const u = new URL(url);
  u.searchParams.delete("_rsc");
  u.searchParams.delete("source");
  return u.pathname + u.search;
}

const OWNER_META = /<meta name="itm-owner" content="([A-Za-z0-9_-]{8,64})"/;

async function storePage(url, res, opened = true) {
  if (!res.ok || res.redirected || !(res.headers.get("content-type") || "").includes("text/html")) return;
  const html = await res.text();
  const owner = OWNER_META.exec(html)?.[1];
  if (!owner) return;
  const key = await deviceKey();
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const data = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, new TextEncoder().encode(html));
  const headers = {};
  for (const h of ["content-type", "content-security-policy"]) if (res.headers.get(h)) headers[h] = res.headers.get(h);
  await run("pages", "readwrite", (s) => s.put({ url: pageKey(url), owner, storedAt: Date.now(), iv, data, headers }));
  if (opened) await setMeta("lastUrl", pageKey(url));
  await trimPages();
  return html;
}

/** Drops expired copies and keeps at most MAX_PAGES (newest). */
async function trimPages() {
  const now = Date.now();
  const rows = (await run("pages", "readonly", (s) => s.getAll())) || [];
  const drop = rows.filter((r) => now - r.storedAt > PAGE_TTL_MS).map((r) => r.url);
  const keep = rows.filter((r) => now - r.storedAt <= PAGE_TTL_MS).sort((a, b) => a.storedAt - b.storedAt);
  while (keep.length > MAX_PAGES) drop.push(keep.shift().url);
  if (drop.length) await run("pages", "readwrite", (s) => drop.forEach((u) => s.delete(u)));
}

/** The saved copy of a page for the current owner, or null. */
async function savedPage(url) {
  const [row, owner] = await Promise.all([run("pages", "readonly", (s) => s.get(pageKey(url))), getMeta("owner")]);
  if (!row || !owner || row.owner !== owner || Date.now() - row.storedAt > PAGE_TTL_MS) return null;
  return row;
}

async function hasSavedPage(url) {
  return !!(await within(savedPage(url), 1500, null));
}

async function pageResponse(row, slow) {
  const key = await deviceKey();
  const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv: row.iv }, key, row.data);
  const html = new TextDecoder().decode(plain).replace(/<head([^>]*)>/i, `<head$1><meta name="itm-cached-at" content="${row.storedAt}">${slow ? '<meta name="itm-slow" content="1">' : ""}`);
  return new Response(html, { status: 200, headers: { ...row.headers, "cache-control": "no-store", "x-itm-from-device": "1" } });
}

async function wipePages() {
  await within(run("pages", "readwrite", (s) => s.clear()), 2000);
  await within(setMeta("owner", null), 1000);
}

// ───────────── static assets ─────────────

async function cacheStatic(urls) {
  const cache = await caches.open(CACHE);
  for (const u of urls) {
    if (await cache.match(u)) continue;
    try {
      const res = await fetch(u, { credentials: "same-origin" });
      if (res.ok) await cache.put(u, res);
    } catch {
      return; // offline again: stop
    }
  }
  const keys = await cache.keys();
  if (keys.length > MAX_STATIC) for (const k of keys.slice(0, keys.length - MAX_STATIC)) await cache.delete(k);
}

/** Every bundle a page refers to (script tags and the router payload), so it can start offline. */
function assetsOf(html) {
  return [...new Set([...html.matchAll(/\/_next\/static\/[A-Za-z0-9_\-./~]+\.(?:js|css|woff2?|ttf)/g)].map((m) => m[0]))];
}

// ───────────── lifecycle ─────────────

self.addEventListener("install", (event) => {
  event.waitUntil(caches.open(CACHE).then((c) => c.addAll(PRECACHE)).then(() => self.skipWaiting()));
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      // Left by older versions: 1.2 MB of fonts only the server uses (PDF).
      .then(() => caches.open(CACHE))
      .then((c) => Promise.all(["/fonts/NotoSans-Regular.ttf", "/fonts/NotoSans-Bold.ttf"].map((u) => c.delete(u))))
      .then(() => self.registration.navigationPreload?.enable())
      .then(() => self.clients.claim()),
  );
});

/** Set when the server could not be reached just now: do not wait long for it for a moment. */
let downUntil = 0;

/** 502-504 come from the proxy while the server restarts: the same as no answer. */
function answered(res) {
  if (res.status >= 502 && res.status <= 504) throw new TypeError("server away");
  return res;
}

/** A page or router request. One dropped connection (Wi-Fi switch, DNS hiccup, closed keep-alive) is tried again. */
async function reach(req, preload) {
  try {
    const res = answered((await preload) || (await fetch(req)));
    downUntil = 0;
    return res;
  } catch (e) {
    if (req.signal?.aborted) throw e;
    await pause(RETRY_AFTER_MS);
    try {
      const res = answered(await fetch(req));
      downUntil = 0;
      return res;
    } catch (again) {
      if (!req.signal?.aborted) downUntil = Date.now() + DOWN_FOR_MS;
      throw again;
    }
  }
}

self.addEventListener("message", (event) => {
  const msg = event.data || {};
  if (msg.type === "owner" && typeof msg.owner === "string") {
    // Confirmed online by the clinic layout: this user may open saved pages; copies of anyone else go.
    event.waitUntil(
      (async () => {
        const prev = await within(getMeta("owner"), 1500, undefined);
        if (prev && prev !== msg.owner) await run("pages", "readwrite", (s) => s.clear());
        await setMeta("owner", msg.owner);
        // What the page on screen runs on, also the parts its HTML does not name (texts of the language).
        if (Array.isArray(msg.assets)) await cacheStatic(msg.assets.filter((u) => typeof u === "string" && u.startsWith("/_next/static/")).slice(0, 200));
        if (Array.isArray(msg.warm)) await warm(msg.warm, msg.owner);
      })().catch(() => {}),
    );
  }
  if (msg.type === "online") downUntil = 0; // the page just had an answer from the server
  if (msg.type === "signed-out") event.waitUntil(wipePages());
});

/** The last request of the person (a page, menu navigation, a form). */
let askedAt = 0;

/** Fetches the main screens (and their bundles) in the background, at most every 2 hours, never on a poor connection. */
async function warm(paths, owner) {
  const link = self.navigator.connection;
  if (link && (link.saveData || /2g/.test(link.effectiveType || ""))) return;
  const last = (await getMeta("warmedAt")) || {};
  if (last.owner === owner && Date.now() - last.at < WARM_EVERY_MS) return;
  await setMeta("warmedAt", { owner, at: Date.now() });
  const start = Date.now();
  for (const path of paths.slice(0, 20)) {
    if (typeof path !== "string" || !PAGE.test(path)) continue;
    askedAt = Math.max(askedAt, Date.now() - QUIET_MS + 700); // at least a short pause between two
    while (Date.now() - askedAt < QUIET_MS) await pause(QUIET_MS - (Date.now() - askedAt));
    if (Date.now() - start > WARM_MAX_MS) return setMeta("warmedAt", {});
    try {
      const res = await fetch(path, { credentials: "same-origin", headers: { accept: "text/html" } });
      const html = await storePage(new URL(path, self.location.origin).href, res, false);
      if (html) await cacheStatic(assetsOf(html));
    } catch {
      return; // offline: try again next time
    }
  }
}

// ───────────── requests ─────────────

function pause(ms) {
  return new Promise((r) => setTimeout(r, ms));
}
const timeout = (ms) => pause(ms).then(() => "timeout");
/** How long to wait before a saved copy is shown. */
const patience = () => (Date.now() < downUntil ? DOWN_TIMEOUT_MS : NAV_TIMEOUT_MS);

async function navigate(event) {
  const req = event.request;
  const url = new URL(req.url);
  if (SIGN_IN.test(url.pathname)) event.waitUntil(wipePages());
  const network = reach(req, event.preloadResponse);
  const keep = (res) => {
    if (PAGE.test(url.pathname)) {
      // The session ended: the server sent the clinic page to sign-in. Drop every saved copy at once.
      if (res.redirected && SIGN_IN.test(new URL(res.url).pathname)) {
        event.waitUntil(wipePages());
        return res;
      }
      event.waitUntil(
        storePage(req.url, res.clone())
          .then((html) => html && cacheStatic(assetsOf(html)))
          .catch(() => {}),
      );
    }
    return res;
  };

  if (PAGE.test(url.pathname)) {
    // No server, or a very slow one: a saved copy meanwhile (the network answer still refreshes the copy).
    const first = await Promise.race([network.then((r) => ({ r }), (e) => ({ e })), timeout(patience())]);
    if (first !== "timeout" && first.r) return keep(first.r);
    const row = await within(savedPage(req.url), 1500, null);
    if (row) {
      if (first === "timeout") event.waitUntil(network.then(keep).catch(() => {}));
      return pageResponse(row, first === "timeout");
    }
    try {
      return keep(await network);
    } catch {
      return (await caches.match(OFFLINE_URL)) || Response.error();
    }
  }

  try {
    return await network;
  } catch {
    // The app's start page (/clinics) offline: open the last clinic page this user had.
    if (url.pathname === "/" || url.pathname === "/clinics") {
      const last = await within(getMeta("lastUrl"), 1500, null);
      if (last && (await hasSavedPage(new URL(last, self.location.origin).href))) return Response.redirect(last, 302);
    }
    return (await caches.match(OFFLINE_URL)) || Response.error();
  }
}

/**
 * Client-side navigation data (RSC). Failing it makes Next.js load the full page, which comes from
 * the device - so only a server that cannot be reached fails it, never a slow one.
 */
async function routerData(event) {
  try {
    return await reach(event.request);
  } catch {
    return Response.error();
  }
}

self.addEventListener("fetch", (event) => {
  const req = event.request;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  if (req.mode === "navigate" || req.headers.get("rsc") === "1" || req.method === "POST") askedAt = Date.now();

  if (req.method === "POST" && req.headers.get("next-action")) {
    // The server's answer is returned untouched — inspecting it must never turn a
    // successful action into a failure (the page would then queue and replay it,
    // running it twice). A sign-out redirect to the login page wipes saved copies.
    event.respondWith(
      fetch(req).then((res) => {
        try {
          const to = (res.headers.get("x-action-redirect") || "").split(";")[0];
          if (to && SIGN_IN.test(new URL(to, self.location.origin).pathname)) event.waitUntil(wipePages());
        } catch {
          /* never let response inspection fail the action */
        }
        return res;
      }),
    );
    return;
  }
  if (req.method !== "GET") return;

  if (req.mode === "navigate") {
    event.respondWith(navigate(event));
    return;
  }

  if (SIGN_IN.test(url.pathname)) event.waitUntil(wipePages());

  if (req.headers.get("rsc") === "1" && !req.headers.get("next-router-prefetch") && PAGE.test(url.pathname)) {
    event.respondWith(routerData(event));
    return;
  }

  if (LOGO.test(url.pathname)) {
    // The clinic's logo: from the device at once, refreshed in the background.
    event.respondWith(
      caches.open(CACHE).then(async (cache) => {
        const hit = await cache.match(req);
        const fresh = fetch(req)
          .then((res) => (res.ok ? cache.put(req, res.clone()).then(() => res) : res))
          .catch(() => hit || Response.error());
        if (hit) {
          event.waitUntil(fresh.catch(() => {}));
          return hit;
        }
        return fresh;
      }),
    );
    return;
  }

  if (!STATIC.test(url.pathname)) return;
  event.respondWith(
    caches.open(CACHE).then(async (cache) => {
      const hit = await cache.match(req);
      if (hit) return hit;
      const res = await fetch(req);
      if (res.ok) cache.put(req, res.clone());
      return res;
    }),
  );
});
