-- The short visit paper (a doctor's own choice) and "this phone has Telegram and WhatsApp".
-- (Table-level grants and the row policies of "DoctorProfile" cover the new columns; the portal role does not get them.)
ALTER TABLE "DoctorProfile" ADD COLUMN "paperShort" BOOLEAN NOT NULL DEFAULT false, ADD COLUMN "phoneMessengers" BOOLEAN NOT NULL DEFAULT false;

-- Farhod MedServis: the owner-doctor asked for both.
UPDATE "DoctorProfile" d
SET "paperShort" = true, "phoneMessengers" = true, "updatedAt" = now() AT TIME ZONE 'UTC'
FROM "Tenant" t, "MembershipRole" mr, "Role" r
WHERE t.slug = 'farhod-medservis' AND d."tenantId" = t.id
  AND mr."membershipId" = d."membershipId" AND mr."tenantId" = t.id AND r.id = mr."roleId" AND r.key = 'clinic_owner';
