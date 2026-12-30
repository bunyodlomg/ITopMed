import pg from "pg";
import { beforeAll, describe, expect, it } from "vitest";
import { nameWords, personNameKey } from "@/lib/name-key";
import { inClinic } from "@/server/clinic/context";
import { knownPatients, patientIdsByName, registerPatient, searchPatients } from "@/server/patients/patients";
import { addStaffMember } from "@/server/clinic/admin";
import { META, PASSWORD, clinicContext, clinicWithOwner, platformActor, uniq } from "./helpers/fixtures";

type Desk = { ctx: Awaited<ReturnType<typeof clinicContext>> };
let o: Desk;
const desk = async (): Promise<Desk> => {
  const c = await clinicWithOwner(await platformActor());
  const login = uniq("desk");
  await addStaffMember(c.ctx, { fullName: "Synthetic Desk", username: login, password: PASSWORD, roleKeys: ["receptionist"] }, META);
  return { ctx: await clinicContext(login, c.slug) };
};
const add = async (lastName: string, firstName: string, birthDate: string, extra: Record<string, string> = {}) => {
  const r = await registerPatient(o.ctx, { lastName, firstName, birthDate, sex: "MALE", ...extra }, { confirmNotDuplicate: true }, META);
  if (!r.ok) throw new Error("duplicate");
  return r.id;
};
let ids: Record<"karimov" | "ganiev" | "yuldashev" | "full", string>;

/** Synthetic people. The desk types a name in any letter case, alphabet, order or usual spelling. */
beforeAll(async () => {
  o = await desk();
  ids = { karimov: await add("КАРИМОВ", "АЛИШЕР", "1962"), ganiev: await add("Ғаниев", "Жамшид", "1970"), yuldashev: await add("Yo'ldoshev", "O'tkir", "1985", { phone: "+998901112233" }), full: await add("Sobirova", "Xurshida", "14.03.1962") };
  for (let i = 0; i < 8; i++) await add(`Sinovov${"abcdefgh"[i]}`, "Bemor", "1990");
});

describe("a person is recognised however the name is typed", () => {
  it("one key for letter case, alphabets and usual spellings; the database works out the same key", async () => {
    const same = [["КАРИМОВ", "каримов", "Karimov", "KARIMOV"], ["Ғаниев", "Ганиев", "G'aniyev", "gʻaniev"], ["Ҳасанов", "Хасанов", "Hasanov", "Xasanov", "Khasanov"], ["Жамшид", "Джамшид", "Jamshid", "Djamshid"], ["Йўлдошев", "Yo'ldoshev", "Yuldoshev"], ["Ёқубов", "Yoqubov", "Yokubov", "Еқубов"], ["Абдулло", "Abdullo", "abdulo"], ["Ўткир", "Уткир", "O'tkir", "Utkir"]];
    for (const g of same) expect(new Set(g.map(personNameKey)).size, g.join()).toBe(1);
    for (const [a, b] of [["Чори", "Хори"], ["Каримов", "Каримова"], ["Шариф", "Сариф"], ["Bemor 2", "Bemor 3"]] as const) expect(personNameKey(a)).not.toBe(personNameKey(b));
    expect(nameWords("  алишер   КАРИМОВ ")).toEqual(["alisher", "karimov"]);
    const db = new pg.Client({ connectionString: process.env.MIGRATION_DATABASE_URL });
    await db.connect();
    const words = [...same.flat(), "Чўлпоной Ҳайдарқизи", "ЩУКИНА Юлия-Анна", "Dmitriy Циолковский", "Xo‘jayev, Zuhra", "Анъанавий Эльёр", "Yiğit 12"];
    const { rows } = await db.query("SELECT w, itm_name_key(w) AS k FROM unnest($1::text[]) w", [words]).finally(() => db.end());
    for (const r of rows as { w: string; k: string }[]) expect(r.k, r.w).toBe(personNameKey(r.w));
  });

  it("search: small letters find capitals, any order, beginnings of words, a mistyped letter", async () => {
    const find = async (q: string) => (await searchPatients(o.ctx, q)).map((p) => p.id);
    for (const q of ["каримов", "karimov", "алишер каримов", "Alisher K", "кар али", "KARIMOV 1962", "karimof alisher"]) expect((await find(q))[0], q).toBe(ids.karimov);
    for (const q of ["ганиев", "ganiev jamshid", "ДЖАМШИД"]) expect((await find(q))[0], q).toBe(ids.ganiev);
    for (const q of ["юлдошев", "уткир", "90 111 22 33"]) expect((await find(q))[0], q).toBe(ids.yuldashev);
    expect(await inClinic(o.ctx, (tx) => patientIdsByName(tx, "алишер кар"))).toEqual([ids.karimov]);
    expect(await find("%")).toEqual([]);
  });

  it("while typing: matches at once; the same name and year is the same person; another year is not", async () => {
    expect((await knownPatients(o.ctx, { lastName: "кар" })).map((p) => [p.id, p.duplicate])).toEqual([[ids.karimov, false]]);
    expect((await knownPatients(o.ctx, { lastName: "karimov", firstName: "alisher", birthDate: "1962" }))[0]).toMatchObject({ id: ids.karimov, same: true, duplicate: true });
    // A full date at the desk is the year of an old paper, and the other way round.
    expect((await knownPatients(o.ctx, { lastName: "karimov", firstName: "alisher", birthDate: "05.09.1962" }))[0]).toMatchObject({ id: ids.karimov, same: true });
    expect((await knownPatients(o.ctx, { lastName: "собирова", firstName: "хуршида", birthDate: "1962" }))[0]).toMatchObject({ id: ids.full, same: true });
    expect(await knownPatients(o.ctx, { lastName: "собирова", firstName: "хуршида", birthDate: "15.03.1962" })).toEqual([expect.objectContaining({ id: ids.full, same: false, duplicate: false })]);
    expect(await knownPatients(o.ctx, { lastName: "karimov", firstName: "alisher", birthDate: "1999" })).toEqual([]);
    expect((await knownPatients(o.ctx, { phone: "90 111-22-33" })).map((p) => p.id)).toEqual([ids.yuldashev]);
    expect(await knownPatients(o.ctx, { lastName: "ka" })).toEqual([]);
  });

  it("saving asks about exactly the people shown while typing, whatever the letter case", async () => {
    const typed = { lastName: "каримов", firstName: "алишер", birthDate: "1962" };
    const r = await registerPatient(o.ctx, { ...typed, sex: "MALE" }, { confirmNotDuplicate: false }, META);
    expect(r).toMatchObject({ ok: false, blocking: false });
    expect(r.ok ? [] : r.duplicates.map((d) => d.id)).toEqual((await knownPatients(o.ctx, typed)).filter((p) => p.duplicate).map((p) => p.id));
  });

  it("another clinic's patients never come up; without patients.read nothing does", async () => {
    const other = await desk();
    expect(await knownPatients(other.ctx, { lastName: "karimov", firstName: "alisher", birthDate: "1962", phone: "+998901112233" })).toEqual([]);
    expect(await searchPatients(other.ctx, "karimov")).toEqual([]);
    await expect(knownPatients({ ...o.ctx, permissions: new Set() }, { lastName: "karimov" })).rejects.toThrow("errors.forbidden");
  });
});

