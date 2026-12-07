/**
 * Automatic updates of the packaged Windows app (scripts/package/build-win.ts).
 *
 * Every push to main that passes the checks is built by CI and published to the
 * GitHub release "main-latest" as ITopMed-Windows.zip + itopmed-windows.json (the
 * manifest: build, commit, size, SHA-256). The running app (scripts/local.ts):
 *   1. reads the manifest a few minutes after it starts and then every 6 hours;
 *   2. when it names a newer build, downloads the zip into %LOCALAPPDATA%\ITopMed\updates,
 *      checks size and SHA-256 and unpacks it into ...\versions\<build> (nothing runs yet);
 *   3. installs it when nobody has used ITop Med for a while: starts the new
 *      "ITop Med.exe", which waits for this one to stop, then starts as usual - the
 *      existing start sequence takes an encrypted backup before any database change;
 *   4. if the new version does not answer within minutes, it marks itself bad and the
 *      previous version starts again.
 * "ITop Med.exe" in any older folder (the desktop shortcut, autostart) hands over to
 * the newest good version in ...\versions, so every entry point opens the same app.
 * Data (settings, database, backups) never moves. A build for another PostgreSQL
 * major version is never installed automatically (its data folder would not open).
 * Off with ITM_AUTO_UPDATE=0 in %LOCALAPPDATA%\ITopMed\.env.
 */
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

export interface BuildInfo {
  /** "<commit time, unix seconds>-<short commit>", also the folder name under versions. */
  build: string;
  commit: string;
  commitTime: number;
  /** Major version of the bundled PostgreSQL: the data folder only opens with the same major. */
  pgMajor: number;
  /** Version of the bundled Node runtime. */
  node: string;
}

export interface Manifest extends BuildInfo {
  file: string;
  size: number;
  sha256: string;
}

export const UPDATE_BASE_URL = "https://github.com/bunyodlomg/ITopMed/releases/download/main-latest";
export const MANIFEST_FILE = "itopmed-windows.json";
export const VERSION_FILE = "version.json";
export const EXE = "ITop Med.exe";
/** A version that failed to start after an update; never chosen again. */
export const BAD_MARK = ".bad";

const BUILD = /^\d{9,12}-[0-9a-f]{7,40}$/;

export function parseBuildInfo(v: unknown): BuildInfo | null {
  if (!v || typeof v !== "object") return null;
  const o = v as Record<string, unknown>;
  if (typeof o.build !== "string" || !BUILD.test(o.build)) return null;
  if (typeof o.commit !== "string" || !/^[0-9a-f]{7,40}$/.test(o.commit)) return null;
  if (typeof o.commitTime !== "number" || !Number.isInteger(o.commitTime) || o.commitTime <= 0) return null;
  if (typeof o.pgMajor !== "number" || !Number.isInteger(o.pgMajor) || o.pgMajor <= 0) return null;
  if (typeof o.node !== "string" || !/^v\d+\.\d+\.\d+$/.test(o.node)) return null;
  if (!o.build.startsWith(`${o.commitTime}-`)) return null;
  return { build: o.build, commit: o.commit, commitTime: o.commitTime, pgMajor: o.pgMajor, node: o.node };
}

export function parseManifest(v: unknown): Manifest | null {
  const info = parseBuildInfo(v);
  if (!info) return null;
  const o = v as Record<string, unknown>;
  if (typeof o.file !== "string" || !/^[\w.-]+\.zip$/.test(o.file)) return null;
  if (typeof o.size !== "number" || !Number.isInteger(o.size) || o.size <= 0 || o.size > 2 * 1024 ** 3) return null;
  if (typeof o.sha256 !== "string" || !/^[0-9a-f]{64}$/.test(o.sha256)) return null;
  return { ...info, file: o.file, size: o.size, sha256: o.sha256 };
}

/** True when `a` was built from a later commit than `b` (no `b`: an old package without version.json). */
export function isNewer(a: Pick<BuildInfo, "commitTime">, b: Pick<BuildInfo, "commitTime"> | null): boolean {
  return !b || a.commitTime > b.commitTime;
}

export function readBuildInfo(dir: string): BuildInfo | null {
  try {
    return parseBuildInfo(JSON.parse(fs.readFileSync(path.join(dir, VERSION_FILE), "utf8")));
  } catch {
    return null;
  }
}

/** Unpacked versions under <data>/versions that can run (have their exe and are not marked bad), newest first. */
export function installedVersions(data: string): { dir: string; info: BuildInfo }[] {
  const root = path.join(data, "versions");
  let names: string[] = [];
  try {
    names = fs.readdirSync(root);
  } catch {
    return [];
  }
  return names
    .filter((n) => BUILD.test(n))
    .map((n) => ({ dir: path.join(root, n), info: readBuildInfo(path.join(root, n)) }))
    .filter((v): v is { dir: string; info: BuildInfo } => !!v.info && v.info.build === path.basename(v.dir) && fs.existsSync(path.join(v.dir, EXE)) && !fs.existsSync(path.join(v.dir, BAD_MARK)))
    .sort((a, b) => b.info.commitTime - a.info.commitTime);
}

/**
 * Removes what is no longer needed under <data>/versions and <data>/updates: unfinished
 * downloads and unpackings, and versions other than the running one and the newest other
 * (the way back). The program folder the clinic unpacked itself is never touched.
 */
export function pruneVersions(data: string, running: string): void {
  const root = path.join(data, "versions");
  const keep = new Set([path.resolve(running)]);
  const other = installedVersions(data).find((v) => path.resolve(v.dir) !== path.resolve(running));
  if (other) keep.add(path.resolve(other.dir));
  let names: string[] = [];
  try {
    names = fs.readdirSync(root);
  } catch {
    names = [];
  }
  for (const n of names) {
    const dir = path.resolve(root, n);
    if (keep.has(dir)) continue;
    try {
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 2 });
    } catch {
      /* in use (a version still starting): next time */
    }
  }
  fs.rmSync(path.join(data, "updates"), { recursive: true, force: true });
}

interface StageOptions {
  data: string;
  current: BuildInfo;
  log: (msg: string) => void;
  base?: string;
  fetchImpl?: typeof fetch;
  /** Unpacks the zip into a folder (Windows: the built-in tar.exe). */
  unzip?: (zip: string, into: string) => void;
}

function windowsUnzip(zip: string, into: string) {
  execFileSync(path.join(process.env.SystemRoot ?? "C:\\Windows", "System32", "tar.exe"), ["-x", "-f", zip, "-C", into], { stdio: "ignore", windowsHide: true });
}

/**
 * Downloads and unpacks a newer build when the release has one. Returns the folder of the
 * version ready to start, or null (nothing newer, or it cannot be installed automatically).
 * Nothing is started and nothing in use is changed.
 */
export async function stageUpdate(o: StageOptions): Promise<string | null> {
  const base = (o.base ?? UPDATE_BASE_URL).replace(/\/+$/, "");
  const get = o.fetchImpl ?? fetch;
  const res = await get(`${base}/${MANIFEST_FILE}`, { cache: "no-store", redirect: "follow", signal: AbortSignal.timeout(30_000) });
  if (!res.ok) throw new Error(`manifest: HTTP ${res.status}`);
  const m = parseManifest(await res.json());
  if (!m) throw new Error("manifest: unreadable");
  if (!isNewer(m, o.current)) return null;
  if (m.pgMajor !== o.current.pgMajor) {
    o.log(`Update ${m.build} uses PostgreSQL ${m.pgMajor} (this computer: ${o.current.pgMajor}); install it by hand.`);
    return null;
  }
  const target = path.join(o.data, "versions", m.build);
  if (fs.existsSync(path.join(target, BAD_MARK))) return null; // tried once and it did not start
  if (readBuildInfo(target)?.build === m.build && fs.existsSync(path.join(target, EXE))) return target;

  o.log(`Downloading update ${m.build} (${Math.round(m.size / 1024 / 1024)} MB)…`);
  const updates = path.join(o.data, "updates");
  fs.mkdirSync(updates, { recursive: true });
  const zip = path.join(updates, `${m.build}.zip`);
  // Slow clinic connections (60 KB/s means ~40 min for this zip): up to 4 hours, then the next check tries again.
  const dl = await get(`${base}/${m.file}`, { cache: "no-store", redirect: "follow", signal: AbortSignal.timeout(4 * 3_600_000) });
  if (!dl.ok || !dl.body) throw new Error(`download: HTTP ${dl.status}`);
  const hash = createHash("sha256");
  let size = 0;
  const out = fs.createWriteStream(zip);
  try {
    for await (const chunk of dl.body as unknown as AsyncIterable<Uint8Array>) {
      size += chunk.length;
      if (size > m.size) throw new Error("download: larger than announced");
      hash.update(chunk);
      if (!out.write(chunk)) await new Promise<void>((r) => out.once("drain", () => r()));
    }
  } finally {
    await new Promise<void>((r) => out.end(() => r()));
  }
  if (size !== m.size || hash.digest("hex") !== m.sha256) {
    fs.rmSync(zip, { force: true });
    throw new Error("download: size or SHA-256 does not match; discarded");
  }

  const partial = path.join(o.data, "versions", `${m.build}.partial`);
  fs.rmSync(partial, { recursive: true, force: true });
  fs.mkdirSync(partial, { recursive: true });
  try {
    (o.unzip ?? windowsUnzip)(zip, partial);
    const inner = path.join(partial, "ITopMed");
    if (readBuildInfo(inner)?.build !== m.build || !fs.existsSync(path.join(inner, EXE))) throw new Error("unpacked folder is not the announced build");
    fs.rmSync(target, { recursive: true, force: true });
    fs.renameSync(inner, target);
  } finally {
    fs.rmSync(partial, { recursive: true, force: true });
    fs.rmSync(zip, { force: true });
  }
  o.log(`Update ${m.build} is ready; it is installed when ITop Med is not in use.`);
  return target;
}
