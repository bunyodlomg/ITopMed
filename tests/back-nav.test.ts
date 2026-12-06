import { describe, expect, it } from "vitest";
import { pageAbove } from "@/components/shell/back-nav";

const menu = ["/c/demo/doctor", "/c/demo/patients", "/c/demo/encounters", "/c/demo/settings"];
const visit = "01a24b03-be11-7879-b994-c2a14c5c16f4";
const paper = "01a22db2-66ed-778f-82d3-043c066c1575";

describe("Back when the screen was opened on its own", () => {
  it("goes from a visit's paper to the visit", () => {
    expect(pageAbove(`/c/demo/encounters/${visit}/document/${paper}`, menu, "/c/demo/doctor")).toBe(`/c/demo/encounters/${visit}`);
    expect(pageAbove(`/c/demo/encounters/${visit}/summary`, menu, "/c/demo/doctor")).toBe(`/c/demo/encounters/${visit}`);
  });
  it("goes from a record to its list in the menu", () => {
    expect(pageAbove(`/c/demo/patients/${visit}`, menu, "/c/demo/doctor")).toBe("/c/demo/patients");
    expect(pageAbove("/c/demo/settings/letterhead", menu, "/c/demo/doctor")).toBe("/c/demo/settings");
  });
  it("goes to the start screen otherwise", () => {
    expect(pageAbove("/c/demo/unknown/page", menu, "/c/demo/doctor")).toBe("/c/demo/doctor");
  });
});
