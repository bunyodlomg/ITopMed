import { describe, expect, it } from "vitest";
import fs from "node:fs";
import { PERMISSIONS, SYSTEM_ROLE_KEYS } from "@/server/authz/permissions";
import { permissionMessageKey } from "@/server/clinic/roles"; // same key as the Roles page

// Role and permission names are looked up with keys built at run time, which the i18n check
// cannot see: a new role or permission must still have a name on the Roles page in every language.
describe("every role and permission has a name in all four languages", () => {
  for (const loc of ["uz-Latn", "uz-Cyrl", "ru", "en"]) {
    it(loc, () => {
      const m = JSON.parse(fs.readFileSync(`messages/${loc}.json`, "utf8")) as Record<string, unknown>;
      const get = (key: string) => key.split(".").reduce<unknown>((o, k) => (o && typeof o === "object" ? (o as Record<string, unknown>)[k] : undefined), m);
      const missing = [...SYSTEM_ROLE_KEYS.map((r) => `roles.${r}`), ...PERMISSIONS.map((p) => permissionMessageKey(p))].filter((k) => typeof get(k) !== "string");
      expect(missing).toEqual([]);
    });
  }
});
