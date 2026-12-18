import { describe, expect, it } from "vitest";
import { inMode } from "@/app/c/[slug]/mode-pages";
import { ROLE_TEMPLATES } from "@/server/authz/permissions";

describe("work mode menus", () => {
  it("the medicine catalog is the doctor's screen, not the admin's", () => {
    expect(inMode("doctor", "medicines")).toBe(true);
    expect(inMode("admin", "medicines")).toBe(false);
    // The pharmacist (no work mode of their own) keeps it.
    expect(inMode("general", "medicines")).toBe(true);
    expect(ROLE_TEMPLATES.doctor).toContain("medicines.manage");
    expect(ROLE_TEMPLATES.pharmacist).toContain("medicines.manage");
  });

  it("the admin keeps the clinic's screens and the desk and cashier only theirs", () => {
    for (const p of ["", "staff", "services", "inventory", "settings"]) expect(inMode("admin", p)).toBe(true);
    expect(inMode("desk", "medicines")).toBe(false);
    expect(inMode("cashier", "medicines")).toBe(false);
  });
});
