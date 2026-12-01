import { describe, expect, it } from "vitest";
import { echoWithoutEcg, isEcg, otherSexService, serviceSex } from "@/lib/service-hints";

describe("services meant for one sex (desk hint)", () => {
  it("recognises the clinic's own names in Latin, Cyrillic and Russian", () => {
    expect(serviceSex("Prostata bezi va siydik pufagi UTT")).toBe("MALE");
    expect(serviceSex("Yorg'oq UTT")).toBe("MALE");
    expect(serviceSex("УТТ: Ёрғоқ")).toBe("MALE");
    expect(serviceSex("Bachadon va ortiqlari + siydik pufagi UTT")).toBe("FEMALE");
    expect(serviceSex("Homiladorlik 12–40 hafta UTT")).toBe("FEMALE");
    expect(serviceSex("УЗИ матки и яичников")).toBe("FEMALE");
    expect(serviceSex("EhoKG (transtorakal)")).toBeNull();
    expect(serviceSex("Buyrak, siydik chiqarish tizimi va siydik pufagi UTT")).toBeNull();
    expect(serviceSex("Umumiy qorin bo'shlig'i a'zolari UTT")).toBeNull();
  });

  it("marks only services of the other sex, and nothing when the sex is unknown", () => {
    expect(otherSexService("Prostata bezi va siydik pufagi UTT", "FEMALE")).toBe(true);
    expect(otherSexService("Prostata bezi va siydik pufagi UTT", "MALE")).toBe(false);
    expect(otherSexService("Homiladorlik 4–12 hafta UTT", "MALE")).toBe(true);
    expect(otherSexService("Homiladorlik 4–12 hafta UTT", null)).toBe(false);
    expect(otherSexService("EKG", "FEMALE")).toBe(false);
  });
});

describe("echo needs an ECG (the clinic's price list)", () => {
  it("tells the echo from the ECG and reminds only when the ECG is missing", () => {
    expect(isEcg("EKG")).toBe(true);
    expect(isEcg("ЭКГ (12 отведений)")).toBe(true);
    expect(isEcg("EhoKG (transtorakal)")).toBe(false);
    expect(echoWithoutEcg(["EhoKG (transtorakal)"])).toBe(true);
    expect(echoWithoutEcg(["EhoKG (transtorakal)", "EKG"])).toBe(false);
    expect(echoWithoutEcg(["Kardiolog ko'ruvi"])).toBe(false);
  });
});
