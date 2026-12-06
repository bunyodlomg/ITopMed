import { describe, expect, it } from "vitest";
import { DEFAULT_LAYOUT, parseLayout } from "@/lib/sheet-layout";

describe("the doctor's visit page layout", () => {
  it("opens as a clean page: complaints, history and examination off", () => {
    expect(DEFAULT_LAYOUT).toMatchObject({ page: true, complaints: false, history: false, examination: false, dx: true });
  });
  it("keeps the doctor's choices and ignores broken or unknown values", () => {
    expect(parseLayout(JSON.stringify({ complaints: true, dx: false, bogus: true }))).toEqual({ ...DEFAULT_LAYOUT, complaints: true, dx: false });
    expect(parseLayout("{not json")).toEqual(DEFAULT_LAYOUT);
    expect(parseLayout(JSON.stringify({ page: "yes" })).page).toBe(true);
  });
});
