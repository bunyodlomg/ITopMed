import fs from "node:fs";
import path from "node:path";

/**
 * Finds message keys the code uses that no catalog has (a missing key shows the raw
 * key path on screen, e.g. "clinic.policy.telegramDocuments").
 *
 * Static and deliberately simple: in files that use next-intl, every call of a short
 * translator-like name (t, tv, tdg …) with a plain string literal is checked. A key is
 * found when it exists as written, or under one of the namespaces the same file asks
 * for (getTranslations("ns") / useTranslations("ns")). Dynamic keys (template strings)
 * are not checked.
 */
type Tree = { [k: string]: string | Tree };

function paths(tree: Tree, prefix = "", out = new Set<string>()) {
  for (const [k, v] of Object.entries(tree)) {
    const key = prefix ? `${prefix}.${k}` : k;
    out.add(key);
    if (typeof v !== "string") paths(v, key, out);
  }
  return out;
}

function files(dir: string, out: string[] = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) {
      if (e.name !== "generated" && e.name !== "node_modules") files(p, out);
    } else if (/\.(ts|tsx)$/.test(e.name)) out.push(p);
  }
  return out;
}

export function checkKeyUsage(root = process.cwd()): string[] {
  const known = paths(JSON.parse(fs.readFileSync(path.join(root, "messages", "en.json"), "utf8")) as Tree);
  const problems: string[] = [];
  for (const file of files(path.join(root, "src"))) {
    const src = fs.readFileSync(file, "utf8");
    if (!/next-intl/.test(src)) continue;
    const namespaces = [
      ...[...src.matchAll(/(?:getTranslations|useTranslations)\(\s*(?:\{[^}]*namespace:\s*)?"([\w.]+)"/g)].map((m) => m[1]!),
      // Small wrappers: const td = (k: string, …) => t(`clinic.dispensary.${k}` …)
      ...[...src.matchAll(/=\s*\([^)]*\)\s*=>\s*\w+\(\s*`([\w.]+)\.\$\{/g)].map((m) => m[1]!),
    ];
    for (const m of src.matchAll(/(?<![\w.])(t[a-zA-Z0-9]{0,5})(?:\.(?:rich|markup|raw|has))?\(\s*"([a-zA-Z][\w-]*(?:\.[\w-]+)*)"/g)) {
      const key = m[2]!;
      if (m[0].includes(".has(")) continue;
      if (known.has(key) || namespaces.some((ns) => known.has(`${ns}.${key}`))) continue;
      const line = src.slice(0, m.index).split("\n").length;
      problems.push(`${path.relative(root, file).replaceAll("\\", "/")}:${line}: no message "${key}"`);
    }
  }
  return problems;
}
