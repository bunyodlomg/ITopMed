import { describe, expect, it } from "vitest";
import { withoutBareHeadings } from "@/lib/paper-text";

describe("a study conclusion as printed", () => {
  it("leaves off a heading the doctor did not fill", () => {
    expect(withoutBareHeadings("Чап қоринча систолик дисфункцияси.\nТавсия:\n")).toBe("Чап қоринча систолик дисфункцияси.");
    expect(withoutBareHeadings("Xulosa:\n\nTavsiya:\nKardiolog ko'rigi.")).toBe("Tavsiya:\nKardiolog ko'rigi.");
  });
  it("keeps a heading with its text and ordinary lines", () => {
    expect(withoutBareHeadings("Tavsiya:\nParhez.\nJigar: me'yorda.")).toBe("Tavsiya:\nParhez.\nJigar: me'yorda.");
  });
});
