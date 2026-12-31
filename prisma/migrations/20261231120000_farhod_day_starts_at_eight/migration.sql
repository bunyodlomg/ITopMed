-- Farhod MedServis: the owner-doctor's day starts at 8:00. The setup assistant had written its standard 9:00.
-- Only blocks still at that 9:00 are moved; hours set by hand to anything else, and the end of the day, stay.
UPDATE "WorkSchedule" w
SET "startMinute" = 480
FROM "Tenant" t, "DoctorProfile" d, "MembershipRole" mr, "Role" r
WHERE t.slug = 'farhod-medservis' AND w."tenantId" = t.id AND w."startMinute" = 540
  AND d.id = w."doctorProfileId" AND d."tenantId" = t.id
  AND mr."membershipId" = d."membershipId" AND mr."tenantId" = t.id AND r.id = mr."roleId" AND r.key = 'clinic_owner'
  AND NOT EXISTS (
    SELECT 1 FROM "WorkSchedule" o
    WHERE o."doctorProfileId" = w."doctorProfileId" AND o.weekday = w.weekday AND o.id <> w.id
      AND o."startMinute" < 540 AND o."endMinute" > 480
  );
