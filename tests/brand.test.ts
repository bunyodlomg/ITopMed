import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { boardLogo, createScreen } from "@/server/queue/board";
import { listBranches } from "@/server/clinic/admin";
import { withAppContext } from "@/server/db";
import { clinicPublicLogo } from "@/server/telegram/clinic-bot";
import { META, clinicWithOwner, platformActor } from "./helpers/fixtures";

const LOGO = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";

describe("a clinic's logo belongs to that clinic only", () => {
  it("the product's own pictures are not a clinic's", () => {
    expect(existsSync("public/brand/logo.png")).toBe(false);
    const clinic = createHash("sha256").update(readFileSync("scripts/deploy/clinics/farhod-medservis-logo-source.png")).digest("hex");
    for (const f of ["public/brand/mark.png", "public/icons/icon-512.png", "src/app/icon.png", "src/app/apple-icon.png"]) expect(createHash("sha256").update(readFileSync(f)).digest("hex")).not.toBe(clinic);
    // Drawn from the script's own emblem, not from a picture of a clinic.
    expect(readFileSync("scripts/brand-assets.ts", "utf8")).not.toMatch(/farhod.*\.png/i);
    for (const f of ["src/components/brand.tsx", "src/components/shell/auth-layout.tsx", "src/components/waiting-room-board.tsx"]) expect(readFileSync(f, "utf8")).not.toMatch(/farhod/i);
  });

  it("sign-in pages and waiting-room screens show the logo of their own clinic, or none", async () => {
    const actor = await platformActor();
    const a = await clinicWithOwner(actor);
    const b = await clinicWithOwner(actor);
    await withAppContext({ tenantId: a.ctx.tenant.id }, (tx) => tx.tenant.update({ where: { id: a.ctx.tenant.id }, data: { logoDataUrl: LOGO }, select: { id: true } }));
    expect(await clinicPublicLogo(a.slug)).toBe(LOGO);
    expect(await clinicPublicLogo(b.slug)).toBeNull();
    expect(await clinicPublicLogo("no-such-clinic")).toBeNull();
    const token = async (o: typeof a) => (await createScreen(o.ctx, { branchId: (await listBranches(o.ctx))[0]!.id, name: "Zal" }, META)).token;
    expect(await boardLogo(await token(a))).toBe(LOGO);
    expect(await boardLogo(await token(b))).toBeNull();
    expect(await boardLogo("aaaaaaaaaaaaaaaaaaaaaaaaaaaa")).toBeNull();
  });
});
