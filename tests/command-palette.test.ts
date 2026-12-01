import { describe, expect, it } from "vitest";
import { matches } from "@/components/shell/command-palette";

describe("quick search (Ctrl/⌘ + K): page matching", () => {
  it("finds a page by any of its words, in any order, ignoring case and Uzbek apostrophes", () => {
    expect(matches("Hisob va toʻlovlar", "tolov")).toBe(true);
    expect(matches("Hisob va toʻlovlar", "to'lov hisob")).toBe(true);
    expect(matches("Bugungi bemorlarim", "BEMOR")).toBe(true);
    expect(matches("Kassa", "kassa tolov")).toBe(false);
    expect(matches("Kassa", "")).toBe(true);
  });
});
