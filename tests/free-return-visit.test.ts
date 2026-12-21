import pg from "pg";
import { describe, expect, it } from "vitest";
import { cancelService } from "@/server/billing/cancel-service";
import { followUpStatus } from "@/server/billing/rules";
import { addStaffMember, listBranches, listStaff } from "@/server/clinic/admin";
import { saveDoctorProfile } from "@/server/clinic/doctors";
import { importPriceList } from "@/server/clinic/price-list";
import { listServices } from "@/server/clinic/resources";
import { listRoles, updateRole } from "@/server/clinic/roles";
import { withAppContext } from "@/server/db";
import { deskCheckIn } from "@/server/reception/desk";
import { addDays, instantToLocalDate, localToInstant, todayIn } from "@/server/scheduling/time";
import { META, PASSWORD, clinicContext, clinicWithOwner, platformActor, uniq } from "./helpers/fixtures";

// The clinic's rule: the patient pays for a consultation, every return within 10 days is free;
// back after that (tests and treatment finished) they pay once more and the next 10 days are free.

const CARDIO = "Kardiolog ko'ruvi";
const NEURO = "Nevrolog ko'ruvi";
const PRICE = 10_000_000n;

async function setup() {
  const o = await clinicWithOwner(await platformActor());
  const tz = o.ctx.tenant.timezone;
  const [branch] = await listBranches(o.ctx);
  await importPriceList(o.ctx, { text: `${CARDIO} 100 ming\n${NEURO} 100 ming\nEKG 30 ming` }, META);
  const services = await listServices(o.ctx);
  const sid = (n: string) => services.find((s) => s.name === n)!.id;
  const person = async (roleKeys: string[]) => {
    const login = uniq("s");
    await addStaffMember(o.ctx, { fullName: `Synthetic ${roleKeys.join(" ")}`, username: login, roleKeys, password: PASSWORD }, META);
    const m = (await listStaff(o.ctx)).members.find((x) => x.user.username === login)!;
    return { membershipId: m.id, ctx: await clinicContext(login, o.slug) };
  };
  const desk = (await person(["receptionist", "cashier"])).ctx;
  // Beside a separate cashier the owner lets the registrar put services on the bill (unpaid).
  const role = (await listRoles(o.ctx)).find((r) => r.key === "receptionist")!;
  await updateRole(o.ctx, role.id, { permissions: [...role.permissions.map((p) => p.permission), "billing.charge"] }, META);
  const registrar = (await person(["receptionist"])).ctx;
  const doctor = await person(["doctor"]);
  const doctorProfileId = await saveDoctorProfile(o.ctx, doctor.membershipId, { specialty: "cardiology", defaultSlotMinutes: 20, acceptsOnlineBooking: false }, META);

  let patientId = "";
  /** The patient comes today; returns the bill with its lines. */
  const come = async (names: string[], ctx = desk) => {
    const who = patientId ? { patientId } : { lastName: "Sintetik", firstName: uniq("Qayta"), birthDate: "1960", sex: "MALE" };
    const r = await deskCheckIn(ctx, { ...who, doctorProfileId, branchId: branch!.id, serviceIds: names.map(sid), payMode: ctx === desk ? "full" : "debt", method: "CARD" }, META);
    if (!r.ok) throw new Error("duplicate");
    patientId = r.patientId;
    const inv = await withAppContext({ tenantId: ctx.tenant.id, userId: ctx.principal.user.id }, (tx) => tx.invoice.findUniqueOrThrow({ where: { id: r.invoiceId! }, include: { lines: true } }));
    return { ...inv, line: (n: string) => inv.lines.find((l) => l.serviceId === sid(n))! };
  };
  /** Moves a bill to the given minute of the clinic's day, `daysAgo` days back. */
  const billedAt = async (invoiceId: string, daysAgo: number, minute: number) => {
    const at = localToInstant(addDays(todayIn(tz), -daysAgo), minute, tz).toISOString().slice(0, -1);
    const c = new pg.Client({ connectionString: process.env.MIGRATION_DATABASE_URL });
    await c.connect();
    await c.query("BEGIN");
    for (const [table, cols, key] of [["InvoiceLine", ["createdAt"], "invoiceId"], ["Invoice", ["createdAt", "issuedAt"], "id"]] as const) {
      await c.query(`ALTER TABLE "${table}" DISABLE TRIGGER USER`);
      await c.query(`UPDATE "${table}" SET ${cols.map((x) => `"${x}" = $2::timestamp`).join(", ")} WHERE "${key}" = $1`, [invoiceId, at]);
      await c.query(`ALTER TABLE "${table}" ENABLE TRIGGER USER`);
    }
    await c.query("COMMIT");
    await c.end();
  };
  /** The last free day the desk shows; null = nothing free. */
  const shown = async () => {
    const { freeUntil } = await followUpStatus(desk, patientId);
    return freeUntil ? instantToLocalDate(freeUntil, tz) : null;
  };
  const inDays = (n: number) => addDays(todayIn(tz), n);
  return { come, billedAt, shown, inDays, sid, registrar, doctor: doctor.ctx, patient: () => patientId };
}

describe("free return visit within 10 days", () => {
  it("pays, returns free, finishes the treatment, pays once more, returns free again", async () => {
    const s = await setup();
    const first = await s.come([CARDIO]);
    expect(first).toMatchObject({ totalMinor: PRICE, paidMinor: PRICE, status: "PAID" });
    expect(await s.shown()).toBe(s.inDays(10));

    // Day 5 and day 10: free both times, the bill is closed with nothing to pay.
    await s.billedAt(first.id, 5, 9 * 60);
    const day5 = await s.come([CARDIO]);
    expect(day5).toMatchObject({ totalMinor: 0n, paidMinor: 0n, status: "PAID" });
    expect(day5.line(CARDIO).discountKind).toBe("FOLLOW_UP");
    await s.billedAt(first.id, 10, 9 * 60);
    await s.billedAt(day5.id, 5, 9 * 60);
    const day10 = await s.come([CARDIO]);
    expect(day10.totalMinor).toBe(0n);

    // Day 20: the free visits in between (10 days ago) did not prolong the period - one payment.
    await s.billedAt(first.id, 20, 9 * 60);
    await s.billedAt(day5.id, 15, 9 * 60);
    await s.billedAt(day10.id, 10, 9 * 60);
    expect(await s.shown()).toBeNull();
    const second = await s.come([CARDIO]);
    expect(second).toMatchObject({ totalMinor: PRICE, paidMinor: PRICE, status: "PAID" });
    expect(await s.shown()).toBe(s.inDays(10));

    // ... and ten new free days from it.
    await s.billedAt(second.id, 7, 9 * 60);
    expect((await s.come([CARDIO])).totalMinor).toBe(0n);
  });

  it("the whole tenth day is free whatever the hour; the eleventh is paid", async () => {
    const s = await setup();
    const first = await s.come([CARDIO]);
    // Paid in the first minute of the day: later than "10 x 24 hours" now, still the tenth day.
    await s.billedAt(first.id, 10, 0);
    expect(await s.shown()).toBe(s.inDays(0));
    const last = await s.come([CARDIO]);
    expect(last.totalMinor).toBe(0n);
    // Paid in the last minute of the day before: the period ended yesterday.
    await s.billedAt(first.id, 11, 24 * 60 - 1);
    expect(await s.shown()).toBeNull();
    expect((await s.come([CARDIO])).totalMinor).toBe(PRICE);
  });

  it("only the consultation is free: tests are paid, and so is another doctor's consultation", async () => {
    const s = await setup();
    const first = await s.come([CARDIO]);
    await s.billedAt(first.id, 3, 9 * 60);
    const again = await s.come([CARDIO, "EKG"]);
    expect([again.line(CARDIO).totalMinor, again.line("EKG").totalMinor, again.paidMinor]).toEqual([0n, 3_000_000n, 3_000_000n]);
    expect((await s.come([NEURO])).totalMinor).toBe(PRICE);
  });

  it("the registrar beside a separate cashier gets the same rule", async () => {
    const s = await setup();
    const first = await s.come([CARDIO]);
    await s.billedAt(first.id, 4, 9 * 60);
    expect(await s.come([CARDIO], s.registrar)).toMatchObject({ totalMinor: 0n, status: "PAID" });
    await s.billedAt(first.id, 11, 9 * 60);
    expect(await s.come([CARDIO], s.registrar)).toMatchObject({ totalMinor: PRICE, status: "ISSUED" });
  });

  it("a consultation taken off the bill opens no free period", async () => {
    const s = await setup();
    await s.come([CARDIO]);
    await cancelService(s.doctor, { patientId: s.patient(), serviceId: s.sid(CARDIO) }, META);
    expect(await s.shown()).toBeNull();
    expect((await s.come([CARDIO])).totalMinor).toBe(PRICE);
  });
});
