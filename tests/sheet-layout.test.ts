import { describe, expect, it } from "vitest";
import { DEFAULT_LAYOUT, parseLayout } from "@/lib/sheet-layout";

describe("the doctor's visit page layout", () => {
  it("opens as the doctor's empty paper: the page, its diagnosis lines and the next visit; every other part off", () => {
    expect(Object.entries(DEFAULT_LAYOUT).filter(([, on]) => on).map(([b]) => b)).toEqual(["page", "dx", "next"]);
  });
  it("keeps the doctor's choices and ignores broken or unknown values", () => {
    expect(parseLayout(JSON.stringify({ complaints: true, dx: false, bogus: true }))).toEqual({ ...DEFAULT_LAYOUT, complaints: true, dx: false });
    expect(parseLayout("{not json")).toEqual(DEFAULT_LAYOUT);
    expect(parseLayout(JSON.stringify({ page: "yes" })).page).toBe(true);
  });
});
