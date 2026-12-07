import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { BAD_MARK, EXE, installedVersions, isNewer, parseManifest, pruneVersions, readBuildInfo, stageUpdate, type BuildInfo } from "../scripts/lib/auto-update";

const info = (t: number, sha = "abcdef123456", pgMajor = 18): BuildInfo => ({ build: `${t}-${sha}`, commit: `${sha}${"0".repeat(28)}`, commitTime: t, pgMajor, node: "v24.11.0" });

const dirs: string[] = [];
const tmp = () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "itm-upd-"));
  dirs.push(d);
  return d;
};
afterEach(() => dirs.splice(0).forEach((d) => fs.rmSync(d, { recursive: true, force: true })));

/** A version folder as build-win.ts makes it. */
function version(data: string, i: BuildInfo, bad = false) {
  const dir = path.join(data, "versions", i.build);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "version.json"), JSON.stringify(i));
  fs.writeFileSync(path.join(dir, EXE), "exe");
  if (bad) fs.writeFileSync(path.join(dir, BAD_MARK), "x");
  return dir;
}

describe("build descriptions", () => {
  it("accepts only well-formed builds and manifests", () => {
    const m = { ...info(1765100000), file: "ITopMed-Windows.zip", size: 10, sha256: "a".repeat(64) };
    expect(parseManifest(m)).toEqual(m);
    expect(parseManifest({ ...m, file: "../evil.zip" })).toBeNull();
    expect(parseManifest({ ...m, build: "../../x" })).toBeNull();
    expect(parseManifest({ ...m, build: "1765100001-abcdef123456" })).toBeNull(); // build must match the commit time
    expect(parseManifest({ ...m, sha256: "short" })).toBeNull();
    expect(parseManifest({ ...m, size: -1 })).toBeNull();
  });
  it("newer = a later commit; an old package without version.json takes any build", () => {
    expect(isNewer(info(2), info(1))).toBe(true);
    expect(isNewer(info(1), info(1))).toBe(false);
    expect(isNewer(info(1), null)).toBe(true);
  });
});

describe("installed versions", () => {
  it("newest first; bad, unfinished or mislabelled folders are skipped", () => {
    const data = tmp();
    version(data, info(1765000000));
    version(data, info(1765200000), true);
    version(data, info(1765100000));
    fs.mkdirSync(path.join(data, "versions", "1765300000-abcdef123456.partial"), { recursive: true });
    const wrong = version(data, info(1765400000));
    fs.writeFileSync(path.join(wrong, "version.json"), JSON.stringify(info(1765500000)));
    expect(installedVersions(data).map((v) => v.info.commitTime)).toEqual([1765100000, 1765000000]);
  });
  it("pruning keeps the running version and one way back, nothing else", () => {
    const data = tmp();
    const a = version(data, info(1765000000));
    const b = version(data, info(1765100000));
    const c = version(data, info(1765200000));
    fs.mkdirSync(path.join(data, "updates"), { recursive: true });
    pruneVersions(data, c);
    expect(fs.existsSync(c)).toBe(true);
    expect(fs.existsSync(b)).toBe(true);
    expect(fs.existsSync(a)).toBe(false);
    expect(fs.existsSync(path.join(data, "updates"))).toBe(false);
  });
});

describe("downloading an update", () => {
  const zipBytes = Buffer.from("pretend this is a zip");
  const sha = createHash("sha256").update(zipBytes).digest("hex");
  const next = info(1765300000, "0123456789ab");
  const manifest = { ...next, file: "ITopMed-Windows.zip", size: zipBytes.length, sha256: sha };
  const fetchWith = (m: unknown, body: Buffer = zipBytes) =>
    (async (url: string) => (String(url).endsWith(".json") ? new Response(JSON.stringify(m)) : new Response(new Uint8Array(body)))) as unknown as typeof fetch;
  /** Stands in for tar.exe: unpacks "the zip" as a program folder of the announced build. */
  const unzip = (build: BuildInfo) => (_zip: string, into: string) => {
    fs.mkdirSync(path.join(into, "ITopMed"), { recursive: true });
    fs.writeFileSync(path.join(into, "ITopMed", "version.json"), JSON.stringify(build));
    fs.writeFileSync(path.join(into, "ITopMed", EXE), "exe");
  };
  const log = () => undefined;

  it("a newer build is downloaded, checked and unpacked into versions/<build>", async () => {
    const data = tmp();
    const dir = await stageUpdate({ data, current: info(1765000000), log, fetchImpl: fetchWith(manifest), unzip: unzip(next) });
    expect(dir).toBe(path.join(data, "versions", next.build));
    expect(readBuildInfo(dir!)).toEqual(next);
    expect(fs.readdirSync(path.join(data, "updates"))).toEqual([]); // the zip is not kept
    // Asked again: already there, no second download.
    const again = await stageUpdate({ data, current: info(1765000000), log, fetchImpl: fetchWith(manifest, Buffer.from("other")), unzip: () => { throw new Error("must not unpack"); } });
    expect(again).toBe(dir);
  });

  it("nothing when the published build is not newer, needs another PostgreSQL, or failed before", async () => {
    const data = tmp();
    expect(await stageUpdate({ data, current: next, log, fetchImpl: fetchWith(manifest), unzip: unzip(next) })).toBeNull();
    expect(await stageUpdate({ data, current: info(1765000000, "abcdef123456", 17), log, fetchImpl: fetchWith(manifest), unzip: unzip(next) })).toBeNull();
    version(data, next, true);
    expect(await stageUpdate({ data, current: info(1765000000), log, fetchImpl: fetchWith(manifest), unzip: unzip(next) })).toBeNull();
  });

  it("a download that does not match the SHA-256, or a zip of another build, is thrown away", async () => {
    const data = tmp();
    await expect(stageUpdate({ data, current: info(1765000000), log, fetchImpl: fetchWith(manifest, Buffer.from("tampered!!!!!!!!!!!!!")), unzip: unzip(next) })).rejects.toThrow(/SHA-256/);
    await expect(stageUpdate({ data, current: info(1765000000), log, fetchImpl: fetchWith(manifest), unzip: unzip(info(1765200000)) })).rejects.toThrow(/not the announced build/);
    expect(installedVersions(data)).toEqual([]);
    expect(fs.existsSync(path.join(data, "versions", `${next.build}.partial`))).toBe(false);
  });
});
