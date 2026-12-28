import { describe, expect, it } from "vitest";
import { addStaffMember, listStaff } from "@/server/clinic/admin";
import { getLetterhead, saveLetterhead } from "@/server/clinic/branding";
import sharp from "sharp";
import { imageFromDataUrl } from "@/server/papers/paper";
import { imageSize } from "@/server/papers/docx";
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
