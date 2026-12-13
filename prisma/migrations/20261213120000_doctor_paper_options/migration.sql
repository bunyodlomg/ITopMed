-- The doctor's own paper choices (lab results on the visit paper, one sheet, drafted study conclusion).
-- Covered by the existing table-level grants on "DoctorProfile" (see 20261111032045); the portal's
-- column grants do not include them.
ALTER TABLE "DoctorProfile" ADD COLUMN "paperLabResults" BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE "DoctorProfile" ADD COLUMN "paperOneSheet" BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE "DoctorProfile" ADD COLUMN "autoConclusion" BOOLEAN NOT NULL DEFAULT true;
