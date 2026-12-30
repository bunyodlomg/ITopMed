import { createHash } from "node:crypto";
import { strToU8, zipSync } from "fflate";
import { describe, expect, it } from "vitest";
import { docxLines } from "@/lib/docx-paper";
import { folderDate, paperDate, personInFileName, personOnPaper, samePerson, sexOnPaper, viewPaper } from "@/lib/paper-archive";
import { sha256Hex, sha256Plain, zipEntries } from "@/lib/zip-reader";
import { synthDocx } from "./helpers/docx";

/** A doctor's Word archive: whose paper, of which day, laid out on the clinic's blank. Synthetic papers only. */
const VISIT = [
  "SINOV KLINIKA", "«SINOV» X.K.", "Uzb Res SSV 14.07.2020 y. Litsenziya №1", "“Namuna” MFY Sinov ko’cha 1 uy.",
  "КАРДИОЛОГ КЎРУВИ", "Бемор: Синовова Биринчи 1962-й   Сана: 14.03.2025-й", "Ташхис: Синов ташхиси.", "Асорати:", "Тавсия:",
  "1. Таб. Синовол 5мг 1 таб 8:00да", "Сайр.", "Врач : С.Н Намунаев", "+998900000000", "( телеграм саволлар учун)",
];
const STUDY = [
  "УТТ диагностика", "Қорин бўшлиғи умумий", "Бемор: Синовов Иккинчи 1950-й Сана: 02.11.2024-й", "Жигар: Ўлчамлари: меъёрда",
  "Контурлари: аниқ.", "КДР\t5.1\t3,8-5,6см", "КСР\t3.4\t2,5-3,8см", "Хулоса: Эхопатология аниқланмади.", "Врач: С.Н Намунаев",
];

describe("whose paper and of which day", () => {
  it("reads the patient on the paper and in the file name", () => {
    expect(personOnPaper(VISIT)).toEqual({ lastName: "Синовова", firstName: "Биринчи", middleName: "", birthYear: 1962 });
    expect(personOnPaper(["1. Умумий маълумотлар: Бемор Ф.И.О – Синовов Учинчи 1971-й. жинси - э"])).toMatchObject({ lastName: "Синовов", firstName: "Учинчи", birthYear: 1971 });
    expect(personOnPaper(["Бемор: -й Сана: .03.2025-й"])).toBeNull();
    expect(personInFileName("2025-й/03.2025-й/14.03.2025-й/Синовова Биринчи 1962-й  кардиолог куруви.docx")).toMatchObject({ lastName: "Синовова", firstName: "Биринчи", birthYear: 1962 });
    expect(personInFileName("Синовов Иккинчи умумий эркаклар.docx")).toMatchObject({ lastName: "Синовов", firstName: "Иккинчи", birthYear: null });
    expect(personInFileName("кардиолог куруви.docx")).toBeNull();
  });

  it("forgives a slip of the pen, never another name or year", () => {
    const p = (lastName: string, firstName: string, birthYear: number | null) => ({ lastName, firstName, middleName: "", birthYear });
    expect(samePerson(p("Синововва", "Биринчи", 1962), p("Синовова", "Бирнчи", 1962))).toBe(true);
    expect(samePerson(p("Синовова", "Биринчи", 1962), p("Sinovova", "Birinchi", null))).toBe(true);
    expect(samePerson(p("Синовова", "Биринчи", 1962), p("Синовова", "Биринчи", 1963))).toBe(false);
    expect(samePerson(p("Синовова", "Биринчи", 1962), p("Намунаева", "Биринчи", 1962))).toBe(false);
  });

  it("takes the day from the folder, whatever way it is written", () => {
    expect(folderDate("а/2025-й/03.2025-й/14.03.2025-й/x.docx")).toBe("2025-03-14");
    expect(folderDate("а/2024-й/11.2024-й/02/x.docx")).toBe("2024-11-02");
    expect(folderDate("а/2024-й/11.2024-й/02,11,2024-й/x.docx")).toBe("2024-11-02");
    expect(folderDate("а/2024-й/11.2024-й/02.10.2024-й/x.docx")).toBe("2024-11-02");
    expect(folderDate("x.docx")).toBeNull();
    // Never the licence's date in the letterhead.
    expect(paperDate(VISIT)).toBe("2025-03-14");
    expect(paperDate(VISIT.slice(0, 5))).toBeNull();
  });

  it("man or woman: the paper's word, a study only one has, the name's ending", () => {
    const who = personOnPaper(VISIT)!;
    expect(sexOnPaper(VISIT, "x.docx", who)).toBe("FEMALE");
    expect(sexOnPaper([], "x.docx", { ...who, lastName: "Синовов" })).toBe("MALE");
    expect(sexOnPaper(["жинси - э"], "x.docx", who)).toBe("MALE");
    expect(sexOnPaper([], "Синов умумий аёллар.docx", { ...who, lastName: "Синов" })).toBe("FEMALE");
    expect(sexOnPaper([], "x.docx", { ...who, lastName: "Мирзо" })).toBe("UNKNOWN");
  });
});

describe("a stored paper on the clinic's blank", () => {
  it("a visit paper: letterhead and phones off, diagnosis, numbered advice", () => {
    const v = viewPaper(VISIT.join("\n"), ["Sinov klinika"]);
    expect(v).toMatchObject({ title: "КАРДИОЛОГ КЎРУВИ", over: "", visit: true, doctor: "С.Н Намунаев", phone: "+998900000000", messengers: true, writtenDate: "2025-03-14" });
    expect(v.blocks).toEqual([
      { t: "key", title: "Ташхис", lines: ["Синов ташхиси."] },
      { t: "advice", title: "Тавсия", lines: ["1. Таб. Синовол 5мг 1 таб 8:00да", "Сайр."] },
    ]);
  });

  it("a study: organs, a table, the conclusion", () => {
    const v = viewPaper(STUDY.join("\n"));
    expect(v).toMatchObject({ title: "Қорин бўшлиғи умумий", over: "УТТ диагностика", visit: false });
    expect(v.blocks).toEqual([
      { t: "part", title: "Жигар", text: "Ўлчамлари: меъёрда" },
      { t: "text", text: "Контурлари: аниқ." },
      { t: "table", rows: [["КДР", "5.1", "3,8-5,6см"], ["КСР", "3.4", "2,5-3,8см"]] },
      { t: "key", title: "Хулоса", lines: ["Эхопатология аниқланмади."] },
    ]);
  });

  it("the old letterhead goes whole, also when the clinic is named otherwise now", () => {
    expect(viewPaper(VISIT.join("\n"), ["Boshqa nom"])).toMatchObject({ title: "КАРДИОЛОГ КЎРУВИ", over: "" });
    expect(viewPaper(["“Namuna” MFY 1 uy.", "КАРДИОЛОГ КЎРУВИ", "FinshaID 1", "Бемор: Синовов Учинчи 1971-й"].join("\n")).title).toBe("КАРДИОЛОГ КЎРУВИ");
  });

  it("keeps what stands beside the patient and whatever it does not know", () => {
    const v = viewPaper(["ЭХО", "Бемор: Синовов Учинчи 1971-й. жинси - э", "Номаълум қатор 7", "Врач: А", "Қўшимча изоҳ"].join("\n"));
    expect(v.blocks.map((b) => (b.t === "text" ? b.text : b.t))).toEqual(["жинси - э", "Номаълум қатор 7", "Қўшимча изоҳ"]);
  });
});

describe("Word reading details", () => {
  const doc = (body: string, numbering?: string) =>
    zipSync({ "word/document.xml": strToU8(`<w:document><w:body>${body}</w:body></w:document>`), ...(numbering ? { "word/numbering.xml": strToU8(numbering) } : {}) });
  it("numbers of a list stay, a marked line stands out, the letterhead's text boxes are not text", () => {
    const item = (t: string, id: number) => `<w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="${id}"/></w:numPr></w:pPr><w:r><w:t>${t}</w:t></w:r></w:p>`;
    const box = `<w:p><w:r><w:pict><w:txbxContent><w:p><w:r><w:t>LOGO</w:t></w:r></w:p></w:txbxContent></w:pict></w:r><w:r><w:t>Бош</w:t></w:r></w:p>`;
    const mark = `<w:p><w:r><w:rPr><w:highlight w:val="yellow"/></w:rPr><w:t>Таҳлил</w:t></w:r></w:p>`;
    const lvl = (id: number, fmt: string) => `<w:abstractNum w:abstractNumId="${id}"><w:lvl w:ilvl="0"><w:numFmt w:val="${fmt}"/></w:lvl></w:abstractNum>`;
    const numbering = `<w:numbering>${lvl(1, "decimal")}${lvl(2, "bullet")}<w:num w:numId="5"><w:abstractNumId w:val="1"/></w:num><w:num w:numId="6"><w:abstractNumId w:val="2"/></w:num></w:numbering>`;
    expect(docxLines(doc(box + item("А", 5) + item("Б", 5) + item("В", 6) + mark, numbering))).toEqual(["Бош", "1. А", "2. Б", "В", "!! Таҳлил"]);
  });

  it("reads a .zip file by file, and hashes as the server does", async () => {
    const paper = synthDocx(VISIT);
    const zip = zipSync({ "2025-й/x.docx": paper, "2025-й/плёнка.bin": [new Uint8Array([1, 2, 3]), { level: 0 }] });
    const entries = (await zipEntries(new Blob([zip as Uint8Array<ArrayBuffer>])))!;
    expect(entries.map((e) => e.path)).toEqual(["2025-й/x.docx", "2025-й/плёнка.bin"]);
    expect(await entries[0]!.bytes()).toEqual(paper);
    expect([...(await entries[1]!.bytes())]).toEqual([1, 2, 3]);
    expect(await zipEntries(new Blob(["not a zip"]))).toBeNull();
    for (const n of [0, 1, 55, 56, 63, 64, 119, 120, 5000]) {
      const b = new Uint8Array(n).map((_, i) => (i * 31) & 255);
      const want = createHash("sha256").update(b).digest("hex");
      expect(sha256Plain(b)).toBe(want);
      expect(await sha256Hex(b)).toBe(want);
    }
  });
});
