-- Earlier visit papers imported from the doctor's Word files (.docx), shown in the
-- patient's history and carried onto a new visit sheet. Clinical: clinic role only.

CREATE TABLE "ImportedPaper" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "patientId" UUID NOT NULL,
    "paperDate" TIMESTAMP(3) NOT NULL,
    "title" TEXT NOT NULL,
    "sourceName" TEXT NOT NULL,
    "sha256" TEXT NOT NULL,
    "text" TEXT NOT NULL,
    "complaints" TEXT NOT NULL DEFAULT '',
    "history" TEXT NOT NULL DEFAULT '',
    "examination" TEXT NOT NULL DEFAULT '',
    "dxPrimary" TEXT NOT NULL DEFAULT '',
    "dxSecondary" TEXT NOT NULL DEFAULT '',
    "dxComplication" TEXT NOT NULL DEFAULT '',
    "plan" TEXT NOT NULL DEFAULT '',
    "createdById" UUID NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "ImportedPaper_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "ImportedPaper_sha_chk" CHECK ("sha256" ~ '^[0-9a-f]{64}$'),
    CONSTRAINT "ImportedPaper_size_chk" CHECK (length("text") <= 200000 AND length("title") <= 200 AND length("sourceName") <= 300)
);
CREATE UNIQUE INDEX "ImportedPaper_tenantId_sha256_key" ON "ImportedPaper"("tenantId", "sha256");
CREATE INDEX "ImportedPaper_tenantId_patientId_paperDate_idx" ON "ImportedPaper"("tenantId", "patientId", "paperDate");
ALTER TABLE "ImportedPaper" ADD CONSTRAINT "ImportedPaper_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "ImportedPaper" ADD CONSTRAINT "ImportedPaper_patientId_fkey" FOREIGN KEY ("patientId") REFERENCES "Patient"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Deleting a patient (app_delete_patient / app_purge_patients) takes their paper copies with them.
ALTER TABLE "PatientPaper" DROP CONSTRAINT "PatientPaper_patientId_fkey";
ALTER TABLE "PatientPaper" ADD CONSTRAINT "PatientPaper_patientId_fkey" FOREIGN KEY ("patientId") REFERENCES "Patient"("id") ON DELETE CASCADE ON UPDATE CASCADE;

REVOKE ALL ON "ImportedPaper" FROM PUBLIC;
GRANT SELECT, INSERT, DELETE ON "ImportedPaper" TO itopmed_app;
GRANT UPDATE ("paperDate", "title", "complaints", "history", "examination", "dxPrimary", "dxSecondary", "dxComplication", "plan") ON "ImportedPaper" TO itopmed_app;
ALTER TABLE "ImportedPaper" ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "ImportedPaper" TO itopmed_app
  USING ("tenantId" = app_current_tenant()) WITH CHECK ("tenantId" = app_current_tenant());
