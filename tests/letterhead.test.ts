import { describe, expect, it } from "vitest";
import { addStaffMember, listStaff } from "@/server/clinic/admin";
import { getLetterhead, saveLetterhead } from "@/server/clinic/branding";
import { DEFAULT_INK, paperLogo } from "@/server/clinic/paper-logo";
import sharp from "sharp";
import { imageFromDataUrl } from "@/server/papers/paper";
import { imageSize, renderDocx } from "@/server/papers/docx";
import { renderPdf } from "@/server/papers/pdf";
import { docxLines } from "@/lib/docx-paper";
import { PaperHead } from "@/components/letterhead";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { META, PASSWORD, clinicContext, clinicWithOwner, platformActor, uniq } from "./helpers/fixtures";

/** A synthetic logo: a filled box of w x h in the middle of a 1200 x 800 white canvas. */
const logoFile = async (w: number, h: number, type: "jpeg" | "webp") => {
  const box = await sharp({ create: { width: w, height: h, channels: 3, background: "#0a2a66" } }).png().toBuffer();
  const bytes = await sharp({ create: { width: 1200, height: 800, channels: 3, background: "#ffffff" } }).composite([{ input: box }])[type]().toBuffer();
  return new File([new Uint8Array(bytes)], `logo.${type}`, { type: `image/${type}` });
};

describe("letterhead", () => {
  it("the logo loses its empty margins; a wide one counts as the clinic's name, an emblem does not", async () => {
    const a = await clinicWithOwner(await platformActor());
    expect(await getLetterhead(a.ctx)).toMatchObject({ logo: null, wordmark: false });

    await saveLetterhead(a.ctx, { logo: await logoFile(900, 300, "jpeg") }, META);
    const wide = await getLetterhead(a.ctx);
    expect(wide.wordmark).toBe(true);
    const size = imageSize(imageFromDataUrl(wide.logo)!)!;
    expect(Math.abs(size.w - 900)).toBeLessThan(12);
    expect(Math.abs(size.h - 300)).toBeLessThan(12);

    // WebP comes out as PNG, so PDF and Word papers can hold it too.
    await saveLetterhead(a.ctx, { logo: await logoFile(400, 400, "webp") }, META);
    const emblem = await getLetterhead(a.ctx);
    expect(emblem.wordmark).toBe(false);
    expect(emblem.logo).toMatch(/^data:image\/png;base64,/);

    // A damaged picture still prints as uploaded, beside the name.
    await saveLetterhead(a.ctx, { logo: new File([new Uint8Array([0xff, 0xd8, 0xff, 0, 1, 2])], "x.jpg") }, META);
    expect(await getLetterhead(a.ctx)).toMatchObject({ logo: "data:image/jpeg;base64,/9j/AAEC", wordmark: false });
  });

  it("beside a wordmark the legal entity stands on one line and the small lines under it; without one it stays under the name", async () => {
    const a = await clinicWithOwner(await platformActor());
    await saveLetterhead(a.ctx, { licenseText: "Litsenziya 000000", logo: await logoFile(900, 300, "jpeg") }, META);
    const data = { ...(await getLetterhead(a.ctx)), legalName: "SINTETIK XK", address: "Sinov ko'chasi 1" };
    const order = (html: string) => ["Sinov ko", "Litsenziya 000000", "SINTETIK XK"].map((x) => html.indexOf(x));
    const [address, license, legal] = order(renderToStaticMarkup(createElement(PaperHead, { data })));
    expect(legal).toBeGreaterThan(0);
    expect(address).toBeGreaterThan(legal!);
    expect(license).toBeGreaterThan(address!);
    const plain = order(renderToStaticMarkup(createElement(PaperHead, { data: { ...data, wordmark: false } })));
    expect(plain[2]).toBeLessThan(plain[0]!);

    // Straight quotes typed in Settings are printed as real ones.
    expect(renderToStaticMarkup(createElement(PaperHead, { data: { ...data, legalName: '"SINTETIK" XK' } }))).toContain("“SINTETIK” XK");

    // A short name never breaks into two lines; a long one may.
    const legalLine = (legalName: string) => /<p[^>]*font-extrabold[^>]*>/.exec(renderToStaticMarkup(createElement(PaperHead, { data: { ...data, legalName } })))![0];
    expect(legalLine('"SINTETIK NFF" XK')).toContain("whitespace-nowrap");
    expect(legalLine("Sintetik uzun nomli mas'uliyati cheklangan jamiyat")).not.toContain("whitespace-nowrap");

    // The same order in Word; the PDF takes a very long name without failing.
    const paper = (name: string) => ({ kind: "document" as const, title: "Sinov", head: { name, lines: [data.address, "Litsenziya 000000"], logo: imageFromDataUrl(data.logo), wordmark: true, ink: data.ink }, blocks: [] });
    const text = docxLines(renderDocx(paper("SINTETIK XK")))!.join("\n");
    expect(text.indexOf("SINTETIK XK")).toBeGreaterThanOrEqual(0);
    expect(text.indexOf(data.address)).toBeGreaterThan(text.indexOf("SINTETIK XK"));
    expect(text.indexOf("Litsenziya 000000")).toBeGreaterThan(text.indexOf(data.address));
    expect((await renderPdf(paper("Juda uzun nomli sintetik mas'uliyati cheklangan jamiyat ".repeat(4)))).length).toBeGreaterThan(1000);
  });

  it("the paper's line takes the logo's own dark colour, always readable on white", async () => {
    const logo = async (...parts: [w: number, color: string][]) => {
      const boxes = await Promise.all(parts.map(async ([w, background]) => ({ input: await sharp({ create: { width: w, height: 200, channels: 3, background } }).png().toBuffer() })));
      let left = 50;
      const placed = boxes.map((b, i) => ({ ...b, top: 100, left: (left += i ? parts[i - 1]![0] : 0) }));
      const bytes = await sharp({ create: { width: 800, height: 400, channels: 3, background: "#ffffff" } }).composite(placed).png().toBuffer();
      return (await paperLogo(`data:image/png;base64,${bytes.toString("base64")}`))!;
    };
    // A red drawing with navy letters: navy, although red covers more.
    expect((await logo([400, "#e01030"], [150, "#0a2a66"])).ink).toBe("#0a2a66");
    // A tiny dark detail does not decide.
    expect((await logo([500, "#b01020"], [10, "#000000"])).ink).toMatch(/^#[ab][0-9a-f][01][0-9a-f][12][0-9a-f]$/);
    // Yellow alone could not be read on white: the same hue, darkened.
    const yellow = (await logo([400, "#ffd000"])).ink;
    const [r, g, b] = [1, 3, 5].map((i) => parseInt(yellow.slice(i, i + 2), 16)) as [number, number, number];
    expect(r).toBeLessThan(150);
    expect(r).toBeGreaterThan(g);
    expect(g).toBeGreaterThan(b);
    // No drawing at all (a blank picture) and no logo: the default.
    expect((await logo()).ink).toBe(DEFAULT_INK);
    expect((await getLetterhead((await clinicWithOwner(await platformActor())).ctx)).ink).toBe(DEFAULT_INK);
  });

  it("licence line and a map link printed as a QR code; only https links; only managers change it", async () => {
    const a = await clinicWithOwner(await platformActor());
    expect((await getLetterhead(a.ctx)).locationQr).toBeNull();

    await expect(saveLetterhead(a.ctx, { licenseText: "", locationUrl: "http://maps.example.test/x" }, META)).rejects.toThrow();
    await expect(saveLetterhead(a.ctx, { licenseText: "", locationUrl: "javascript:alert(1)" }, META)).rejects.toThrow();
    await saveLetterhead(a.ctx, { licenseText: "Litsenziya № 000000 (synthetic)", locationUrl: "https://maps.example.test/clinic" }, META);
    const head = await getLetterhead(a.ctx);
    expect(head.locationUrl).toBe("https://maps.example.test/clinic");
    expect(head.locationQr).toMatch(/^data:image\/png;base64,/);

    // Clearing the field removes the QR code.
    await saveLetterhead(a.ctx, { licenseText: "Litsenziya № 000000 (synthetic)", locationUrl: "" }, META);
    expect((await getLetterhead(a.ctx)).locationQr).toBeNull();

    const login = uniq("s");
    await addStaffMember(a.ctx, { fullName: "Synthetic doctor", username: login, roleKeys: ["doctor"], password: PASSWORD }, META);
    expect((await listStaff(a.ctx)).members.some((m) => m.user.username === login)).toBe(true);
    await expect(saveLetterhead(await clinicContext(login, a.slug), { licenseText: "", locationUrl: "https://maps.example.test/x" }, META)).rejects.toThrow("errors.forbidden");
  });
});
