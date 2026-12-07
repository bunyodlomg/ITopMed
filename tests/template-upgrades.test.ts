import { createHash } from "node:crypto";
import fs from "node:fs";
import { describe, expect, it } from "vitest";
import { clinicSpecSchema, specTemplates } from "../scripts/lib/create-clinic";
import { listTemplates, readTemplateFile } from "@/server/clinic/templates";
import { TEMPLATE_UPGRADES, upgradeShippedTemplates } from "@/server/clinic/template-upgrades";
import { withAppContext } from "@/server/db";
import { clinicWithOwner, platformActor, uniq } from "./helpers/fixtures";

const sha = (s: string) => createHash("sha256").update(s, "utf8").digest("hex");

describe("shipped templates are brought up to date", () => {
  it("only a template still exactly as shipped is changed, in place; a clinic's own edit stays", async () => {
    const { ctx } = await clinicWithOwner(await platformActor());
    const tenantId = ctx.tenant.id;
    const asShipped = uniq("Шаблон");
    const edited = uniq("Шаблон");
    const ids = await withAppContext({ tenantId }, async (tx) => {
      const a = await tx.clinicTemplate.create({ data: { id: crypto.randomUUID(), tenantId, kind: "DOCUMENT", name: asShipped, content: "эски матн", createdById: ctx.principal.user.id }, select: { id: true } });
      const b = await tx.clinicTemplate.create({ data: { id: crypto.randomUUID(), tenantId, kind: "DOCUMENT", name: edited, content: "клиника ўзгартирган матн", createdById: ctx.principal.user.id }, select: { id: true } });
      return [a.id, b.id];
    });
    const upgrades = [
      { kind: "DOCUMENT" as const, name: asShipped, from: [sha("эски матн")], to: "янги матн" },
      { kind: "DOCUMENT" as const, name: edited, from: [sha("эски матн")], to: "янги матн" },
    ];
    expect(await upgradeShippedTemplates(upgrades)).toBeGreaterThanOrEqual(1);
    const list = await listTemplates(ctx);
    expect(list.find((t) => t.name === asShipped)).toMatchObject({ id: ids[0], content: "янги матн" });
    expect(list.find((t) => t.name === edited)).toMatchObject({ id: ids[1], content: "клиника ўзгартирган матн" });
    // Running again changes nothing.
    const again = await upgradeShippedTemplates(upgrades);
    expect((await listTemplates(ctx)).find((t) => t.name === asShipped)!.content).toBe("янги матн");
    expect(again).toBe(0);
  });

  it("the upgrade list is the current text of every shipped pack (run `npm run templates:upgrades` after changing one)", () => {
    const current = new Map<string, Set<string>>();
    const add = (t: { kind: string; name: string; content: string }) => {
      const k = `${t.kind}|${t.name}`;
      if (!current.has(k)) current.set(k, new Set());
      current.get(k)!.add(t.content);
    };
    for (const f of fs.readdirSync("scripts/deploy/clinics").filter((x) => x.endsWith(".json"))) specTemplates(clinicSpecSchema.parse(JSON.parse(fs.readFileSync(`scripts/deploy/clinics/${f}`, "utf8")))).forEach(add);
    for (const f of fs.readdirSync("docs/klinikalar").filter((x) => x.endsWith(".json"))) readTemplateFile(fs.readFileSync(`docs/klinikalar/${f}`, "utf8")).ready.forEach(add);
    expect(TEMPLATE_UPGRADES.length).toBeGreaterThan(0);
    for (const u of TEMPLATE_UPGRADES) {
      expect(current.get(`${u.kind}|${u.name}`)?.has(u.to), u.name).toBe(true);
      expect(u.from).not.toContain(sha(u.to));
    }
  });
});
