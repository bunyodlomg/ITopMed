import { describe, expect, it } from "vitest";
import { priceAfterRules, type PricedService } from "@/lib/price-rules";
import { followUpStatus, priceRulesFor } from "@/server/billing/rules";
import { addStaffMember, listBranches, listStaff } from "@/server/clinic/admin";
import { saveDoctorProfile } from "@/server/clinic/doctors";
import { importPriceList } from "@/server/clinic/price-list";
import { listBenefitCategories, saveBenefitCategory, savePackage } from "@/server/clinic/pricing";
import { listServices } from "@/server/clinic/resources";
import { withAppContext } from "@/server/db";
import { deskCheckIn } from "@/server/reception/desk";
import { META, PASSWORD, clinicContext, clinicWithOwner, platformActor, uniq } from "./helpers/fixtures";

// The sum the desk sees before the check-in is the sum on the bill, whatever discounts meet.

async function setup() {
  const o = await clinicWithOwner(await platformActor());
  const [branch] = await listBranches(o.ctx);
  // Prices that do not divide evenly, so rounding is compared too.
  await importPriceList(o.ctx, { text: "Kardiolog ko'ruvi 99 999\nEKG 33 333\nEXO 120 001\nMassaj 50 ming" }, META);
  const services = await listServices(o.ctx);
  const sid = (n: string) => services.find((s) => s.name === n)!.id;
  const person = async (roleKeys: string[]) => {
    const login = uniq("s");
    await addStaffMember(o.ctx, { fullName: "Synthetic staff", username: login, roleKeys, password: PASSWORD }, META);
    return { id: (await listStaff(o.ctx)).members.find((x) => x.user.username === login)!.id, ctx: await clinicContext(login, o.slug) };
  };
  const desk = (await person(["receptionist", "cashier"])).ctx;
  const doctorProfileId = await saveDoctorProfile(o.ctx, (await person(["doctor"])).id, { specialty: "cardiology", defaultSlotMinutes: 20, acceptsOnlineBooking: false }, META);
  await saveBenefitCategory(o.ctx, { name: "Synthetic veterans", discountPercent: 15 }, META);
  await savePackage(o.ctx, { name: "Synthetic heart", discountPercent: 25, serviceIds: [sid("EKG"), sid("EXO")] }, META);
  await savePackage(o.ctx, { name: "Synthetic small", discountPercent: 7, serviceIds: [sid("EKG"), sid("Massaj")] }, META);
  const benefitId = (await listBenefitCategories(o.ctx))[0]!.id;

  let born = 1940;
  /** What the screen shows (sum) and what the bill then says. */
  const visit = async (names: string[], who: { patientId?: string; benefitId?: string; exception?: boolean }) => {
    const rules = await priceRulesFor(desk, who.patientId ?? null);
    const free = who.patientId ? (await followUpStatus(desk, who.patientId)).free.map((f) => f.serviceId) : [];
    const list: PricedService[] = services.map((s) => ({ id: s.id, priceMinor: s.priceMinor.toString(), consultation: s.kind === "CONSULTATION", freeUntil: free.includes(s.id) ? "x" : undefined }));
    const chosen = new Set(names.map(sid));
    const shown = list.filter((s) => chosen.has(s.id)).reduce((sum, s) => sum + priceAfterRules(s, chosen, rules, { benefitId: who.benefitId, exception: who.exception }), 0n);
    const patient = who.patientId ? { patientId: who.patientId } : { lastName: uniq("Sintetik"), firstName: uniq("Narx"), birthDate: String(born++), sex: "MALE", benefitCategoryId: who.benefitId ?? "" };
    const r = await deskCheckIn(desk, { ...patient, doctorProfileId, branchId: branch!.id, serviceIds: [...chosen], payMode: "full", method: "CARD", ...(who.exception ? { freeVisit: "on", freeVisitReason: "Synthetic reason" } : {}) }, META);
    if (!r.ok) throw new Error("duplicate");
    const inv = await withAppContext({ tenantId: desk.tenant.id, userId: desk.principal.user.id }, (tx) => tx.invoice.findUniqueOrThrow({ where: { id: r.invoiceId! } }));
    expect({ names, total: inv.totalMinor, paid: inv.paidMinor }).toEqual({ names, total: shown, paid: shown });
    return { patientId: r.patientId, shown };
  };
  return { visit, benefitId };
}

describe("the desk's total before the bill", () => {
  it("equals the bill: category, packages, free return, exception and their mixes", async () => {
    const s = await setup();
    const K = "Kardiolog ko'ruvi";
    // No category: full price, a package only when complete, the better of two packages.
    expect((await s.visit([K, "EKG"], {})).shown).toBe(13_333_200n);
    await s.visit(["EKG", "EXO"], {});
    await s.visit(["EKG", "EXO", "Massaj"], {});
    // A new patient whose category is chosen in the form.
    const v = await s.visit([K], { benefitId: s.benefitId });
    expect(v.shown).toBe(8_500_000n);
    // The same patient later: the category is on the card, the consultation free, the package better than the category.
    await s.visit([K, "EKG", "EXO", "Massaj"], { patientId: v.patientId });
    await s.visit(["Massaj"], { patientId: v.patientId });
    expect((await s.visit([K], { exception: true })).shown).toBe(0n);
    await s.visit([K, "EKG", "Massaj"], { benefitId: s.benefitId, exception: true });
  });
});
