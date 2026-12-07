/**
 * Writes src/server/clinic/template-upgrades.json: for every template ITop Med ships (clinic
 * specs in scripts/deploy/clinics, importable files in docs/klinikalar), its current text and the
 * SHA-256 of each earlier text found in git history, as a clinic stored it. The worker then
 * updates templates still exactly as shipped (src/server/clinic/template-upgrades.ts).
 *   npm run templates:upgrades      (after changing a shipped template; commit the JSON)
 */
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { clinicSpecSchema, specTemplates } from "./lib/create-clinic";
import { readTemplateFile } from "../src/server/clinic/templates";
import type { TemplateUpgrade } from "../src/server/clinic/template-upgrades";

const ROOT = path.resolve(import.meta.dirname, "..");
const OUT = path.join(ROOT, "src", "server", "clinic", "template-upgrades.json");
const sha = (s: string) => createHash("sha256").update(s, "utf8").digest("hex");
const git = (...args: string[]) => execFileSync("git", args, { cwd: ROOT, encoding: "utf8", maxBuffer: 256 * 1024 * 1024 });

type Stored = { kind: TemplateUpgrade["kind"]; name: string; content: string };
const packs: { file: string; read: (text: string) => Stored[] }[] = [
  ...fs.readdirSync(path.join(ROOT, "scripts", "deploy", "clinics")).filter((f) => f.endsWith(".json")).map((f) => ({
    file: `scripts/deploy/clinics/${f}`,
    read: (text: string) => specTemplates(clinicSpecSchema.parse(JSON.parse(text))),
  })),
  ...fs.readdirSync(path.join(ROOT, "docs", "klinikalar")).filter((f) => f.endsWith(".json")).map((f) => ({
    file: `docs/klinikalar/${f}`,
    read: (text: string) => readTemplateFile(text).ready,
  })),
];

const out: TemplateUpgrade[] = [];
for (const pack of packs) {
  const now = pack.read(fs.readFileSync(path.join(ROOT, pack.file), "utf8"));
  const earlier = new Map<string, Set<string>>();
  const commits = git("log", "--format=%H", "--follow", "--", pack.file).split("\n").filter(Boolean);
  for (const c of commits) {
    let old: Stored[];
    try {
      old = pack.read(git("show", `${c}:${pack.file}`));
    } catch {
      continue; // a version the current code cannot read was never usable as is
    }
    for (const t of old) {
      const key = `${t.kind}|${t.name}`;
      if (!earlier.has(key)) earlier.set(key, new Set());
      earlier.get(key)!.add(sha(t.content));
    }
  }
  for (const t of now) {
    const from = [...(earlier.get(`${t.kind}|${t.name}`) ?? [])].filter((s) => s !== sha(t.content)).sort();
    if (from.length) out.push({ kind: t.kind, name: t.name, from, to: t.content });
  }
  console.log(`${pack.file}: ${commits.length} versions, ${now.length} templates, ${out.filter((u) => now.some((t) => t.name === u.name && t.content === u.to)).length} with earlier versions`);
}
// Two packs may ship a template of the same name: an earlier text of one must not turn into the other.
const seen = new Map<string, TemplateUpgrade>();
for (const u of out) {
  for (const s of u.from) {
    const k = `${u.kind}|${u.name}|${s}`;
    if (seen.has(k) && seen.get(k)!.to !== u.to) throw new Error(`Same earlier text upgrades to two versions: ${u.name}`);
    seen.set(k, u);
  }
}
fs.writeFileSync(OUT, JSON.stringify(out, null, 1) + "\n");
console.log(`Wrote ${out.length} upgrades to ${path.relative(ROOT, OUT)}`);
