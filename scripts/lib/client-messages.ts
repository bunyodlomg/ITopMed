import fs from "node:fs";
import path from "node:path";

/**
 * Which message namespaces the browser never needs. Every page embeds the
 * messages handed to NextIntlClientProvider in its HTML; the whole catalog is
 * ~200–290 KB per language, most of it texts only the server renders. Sending
 * only what client code can show makes every first load lighter (slow
 * connections feel it most).
 *
 * A namespace (or a second-level one, "clinic.lab") is left out only when no
 * code that can reach the browser names it: client components, everything in
 * src/components and src/lib, server actions and the server services (their
 * message keys come back to client forms as results), plus successMessage="…"
 * props. A namespace a client file takes whole (useTranslations("setup")) or
 * builds keys under dynamically (`setup.${x}`) keeps all of its keys.
 * Server pages translate with their own catalogs and are not limited by this.
 */
type Tree = Record<string, unknown>;

function files(dir: string, out: string[] = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) {
      if (e.name !== "generated" && e.name !== "node_modules") files(p, out);
    } else if (/\.(ts|tsx)$/.test(e.name)) out.push(p);
  }
  return out;
}

/** Message paths the browser may need are found in this text. */
export function reachableText(root = process.cwd()): string {
  const parts: string[] = [];
  for (const f of files(path.join(root, "src"))) {
    const rel = path.relative(root, f).split(path.sep).join("/");
    // The lab blank's names are given to the picker as props (translated on the server).
    if (rel === "src/lib/lab-catalog.ts" || rel === "src/i18n/client-messages.ts") continue;
    const src = fs.readFileSync(f, "utf8");
    const head = src.slice(0, 300);
    if (/^["']use (client|server)["']/m.test(head) || /^src\/(components|lib|server|hooks)\//.test(rel) || /actions\.tsx?$/.test(rel)) parts.push(src);
    else parts.push(...(src.match(/successMessage=["'][^"']+["']/g) ?? []));
  }
  return parts.join("\n");
}

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Paths ("nav", "clinic.lab") the client provider leaves out. */
export function serverOnlyMessagePaths(root = process.cwd()): string[] {
  const text = reachableText(root);
  const catalog = JSON.parse(fs.readFileSync(path.join(root, "messages", "uz-Latn.json"), "utf8")) as Tree;
  const out: string[] = [];
  for (const [top, v] of Object.entries(catalog)) {
    const named = new RegExp(`["'\`]${esc(top)}[."'\`]`);
    if (!named.test(text)) {
      out.push(top);
      continue;
    }
    if (!v || typeof v !== "object") continue;
    const whole = new RegExp(`Translations\\(\\s*["'\`]${esc(top)}["'\`]\\s*\\)|["'\`]${esc(top)}\\.\\$\\{`);
    if (whole.test(text)) continue;
    for (const k of Object.keys(v as Tree)) {
      if (!new RegExp(`["'\`]${esc(top)}\\.${esc(k)}[."'\`]`).test(text)) out.push(`${top}.${k}`);
    }
  }
  return out.sort();
}
