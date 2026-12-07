import { createElement, Fragment } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { emphasize } from "@/components/document-text";

const html = (text: string) => renderToStaticMarkup(createElement(Fragment, null, ...emphasize(text)));

describe("medicine lines as the doctor writes them: times red, doses bold", () => {
  it("marks intake times and their ranges", () => {
    const out = html("Таб. Брелор 90 мг 1 таб 2 маҳал 8:30-20:30да 3 ой.");
    expect(out).toContain('<strong data-time="true" class="font-semibold text-danger">8:30-20:30</strong>да');
    expect(out).toContain('<strong class="font-bold">90 мг</strong>');
  });

  it("keeps every character and leaves dates and plain numbers alone", () => {
    const line = "Digoksin 0,25 mg (digoxin) — 1 tabletka — тушлик 14:00 · 10 кун · 05.12.2026";
    expect(emphasize(line).map((n) => (typeof n === "string" ? n : (n as { props: { children: string } }).props.children)).join("")).toBe(line);
    const out = html(line);
    expect(out).toContain(">14:00</strong>");
    expect(out).toContain(">0,25 mg</strong>");
    expect(out).not.toContain(">10</strong>");
    expect(out).not.toContain(">05.12</strong>");
  });
});
