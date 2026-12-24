import fs from "node:fs";
import { describe, expect, it } from "vitest";
import { adminPlace, inMode } from "@/app/c/[slug]/mode-pages";

describe("the administrator's menu", () => {
  it("has a place for every page the administrator's mode shows, so no page falls out of the menu", () => {
    const layout = fs.readFileSync("src/app/c/[slug]/layout.tsx", "utf8");
    const pages = [...new Set([...layout.matchAll(/href: `\$\{base\}\/([a-z-]+)`, label: t\("nav\./g)].map((m) => m[1]!))];
    expect(pages.length).toBeGreaterThan(30);
    const lost = pages.filter((p) => inMode("admin", p) && !adminPlace(p));
    // The dispensary list belongs to doctors (NOT_ADMIN), so it is not expected here either.
    expect(lost).toEqual([]);
    expect(adminPlace("")).toEqual({ section: "home", order: 0 });
  });
});
