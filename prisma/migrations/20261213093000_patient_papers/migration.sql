-- "My papers": PDF copies of the papers a clinic printed or sent for a patient,
-- opened by the patient in the portal (QR code on the printed paper). The patient
-- already holds the printed copy; the portal shows them nothing else of the record.

CREATE TABLE "PatientPaper" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "patientId" UUID NOT NULL,
    "refKey" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "issuedAt" TIMESTAMP(3) NOT NULL,
    "pdf" BYTEA NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "PatientPaper_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "PatientPaper_kind_chk" CHECK ("kind" IN ('document', 'prescription', 'lab', 'study')),
    CONSTRAINT "PatientPaper_size_chk" CHECK (octet_length("pdf") <= 8388608)
);
CREATE UNIQUE INDEX "PatientPaper_tenantId_patientId_refKey_key" ON "PatientPaper"("tenantId", "patientId", "refKey");
CREATE INDEX "PatientPaper_tenantId_patientId_issuedAt_idx" ON "PatientPaper"("tenantId", "patientId", "issuedAt");
ALTER TABLE "PatientPaper" ADD CONSTRAINT "PatientPaper_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "PatientPaper" ADD CONSTRAINT "PatientPaper_patientId_fkey" FOREIGN KEY ("patientId") REFERENCES "Patient"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Clinic role: keeps and replaces copies within its clinic. Platform role: nothing (clinical).
REVOKE ALL ON "PatientPaper" FROM PUBLIC;
GRANT SELECT, INSERT, DELETE ON "PatientPaper" TO itopmed_app;
GRANT UPDATE ("title", "issuedAt", "pdf", "updatedAt") ON "PatientPaper" TO itopmed_app;
-- Portal role: the patient's own copies, read only.
GRANT SELECT ("id", "tenantId", "patientId", "kind", "title", "issuedAt", "pdf") ON "PatientPaper" TO itopmed_portal;
ALTER TABLE "PatientPaper" ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "PatientPaper" TO itopmed_app
  USING ("tenantId" = app_current_tenant()) WITH CHECK ("tenantId" = app_current_tenant());
CREATE POLICY portal_own ON "PatientPaper" FOR SELECT TO itopmed_portal
  USING ("patientId" = (SELECT portal_current_patient()) AND "tenantId" = (SELECT portal_current_tenant()));
