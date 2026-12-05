-- Referral to the laboratory (the clinic's paper lab blank, e.g. DIATEST): the
-- tests the doctor ticked for this visit, printed for the patient to take to
-- the lab. One per visit; the doctor can change it while the visit is open.
-- Items are keys of the built-in blank ("cbc", "toxo.igm"), never free text
-- with patient data; "note" holds tests the blank does not list.
CREATE TABLE "LabReferral" (
  "id" UUID NOT NULL,
  "tenantId" UUID NOT NULL,
  "patientId" UUID NOT NULL,
  "encounterId" UUID NOT NULL,
  "items" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  "note" TEXT NOT NULL DEFAULT '',
  "createdById" UUID NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT (now() AT TIME ZONE 'UTC'),
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT (now() AT TIME ZONE 'UTC'),
  CONSTRAINT "LabReferral_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "LabReferral_chk" CHECK (cardinality("items") <= 300 AND length("note") <= 1000)
);
CREATE UNIQUE INDEX "LabReferral_encounterId_key" ON "LabReferral"("encounterId");
CREATE INDEX "LabReferral_tenantId_patientId_idx" ON "LabReferral"("tenantId", "patientId");
ALTER TABLE "LabReferral" ADD CONSTRAINT "LabReferral_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
-- Removing a patient (app_delete_patient / app_purge_patients) takes the referral along.
ALTER TABLE "LabReferral" ADD CONSTRAINT "LabReferral_patientId_fkey" FOREIGN KEY ("patientId") REFERENCES "Patient"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "LabReferral" ADD CONSTRAINT "LabReferral_encounterId_fkey" FOREIGN KEY ("encounterId") REFERENCES "Encounter"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Clinical table: clinic role only (never platform, never portal).
REVOKE ALL ON "LabReferral" FROM PUBLIC;
GRANT SELECT, INSERT ON "LabReferral" TO itopmed_app;
GRANT UPDATE ("items", "note", "updatedAt") ON "LabReferral" TO itopmed_app;
ALTER TABLE "LabReferral" ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "LabReferral" TO itopmed_app
  USING ("tenantId" = app_current_tenant()) WITH CHECK ("tenantId" = app_current_tenant());
