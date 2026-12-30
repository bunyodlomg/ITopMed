-- The doctor's name as printed beside the phone and Telegram at the foot of the visit paper.
-- (Table-level grants and the row policies of "DoctorProfile" cover the new column; the portal role does not get it.)
ALTER TABLE "DoctorProfile" ADD COLUMN "paperName" TEXT;

-- Farhod MedServis: the owner-doctor's contact as asked for on the paper. The phone already kept is not changed.
UPDATE "DoctorProfile" d
SET "paperName" = 'Ф.Н. Қорабоев', "contactTelegram" = '@fqkardiologist', "updatedAt" = now() AT TIME ZONE 'UTC'
FROM "Tenant" t, "MembershipRole" mr, "Role" r
WHERE t.slug = 'farhod-medservis' AND d."tenantId" = t.id
  AND mr."membershipId" = d."membershipId" AND mr."tenantId" = t.id AND r.id = mr."roleId" AND r.key = 'clinic_owner';
