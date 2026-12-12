-- Three things the clinic's doctor asked for after working with the program:
--
-- 1. NextVisitPlan: with "come back on …" the doctor says what will be done then
--    (the clinic's services) and which lab results to bring. Nothing goes on
--    today's bill: the desk gets the services ticked when the patient returns
--    (on the day, earlier or later), and the doctor sees the plan on that sheet.
--    One per visit it was made in. "labItems" are keys of the built-in lab
--    blank, "note" is the doctor's free text.
CREATE TABLE "NextVisitPlan" (
  "id" UUID NOT NULL,
  "tenantId" UUID NOT NULL,
  "patientId" UUID NOT NULL,
  "encounterId" UUID NOT NULL,
  "doctorProfileId" UUID NOT NULL,
  "dueDate" DATE,
  "serviceIds" UUID[] NOT NULL DEFAULT ARRAY[]::UUID[],
  "labItems" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  "note" TEXT NOT NULL DEFAULT '',
  -- OPEN: waiting for the patient; USED: taken over by the visit in usedAppointmentId; CANCELLED.
  "status" TEXT NOT NULL DEFAULT 'OPEN',
  "usedAppointmentId" UUID,
  "createdById" UUID NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT (now() AT TIME ZONE 'UTC'),
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT (now() AT TIME ZONE 'UTC'),
  CONSTRAINT "NextVisitPlan_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "NextVisitPlan_chk" CHECK (
    "status" IN ('OPEN', 'USED', 'CANCELLED') AND cardinality("serviceIds") <= 30
    AND cardinality("labItems") <= 300 AND length("note") <= 1000
    AND (("status" = 'USED') = ("usedAppointmentId" IS NOT NULL))
  )
);
CREATE UNIQUE INDEX "NextVisitPlan_encounterId_key" ON "NextVisitPlan"("encounterId");
CREATE INDEX "NextVisitPlan_tenantId_patientId_status_idx" ON "NextVisitPlan"("tenantId", "patientId", "status");
CREATE INDEX "NextVisitPlan_usedAppointmentId_idx" ON "NextVisitPlan"("usedAppointmentId");
ALTER TABLE "NextVisitPlan" ADD CONSTRAINT "NextVisitPlan_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "NextVisitPlan" ADD CONSTRAINT "NextVisitPlan_patientId_fkey" FOREIGN KEY ("patientId") REFERENCES "Patient"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "NextVisitPlan" ADD CONSTRAINT "NextVisitPlan_encounterId_fkey" FOREIGN KEY ("encounterId") REFERENCES "Encounter"("id") ON DELETE CASCADE ON UPDATE CASCADE;
REVOKE ALL ON "NextVisitPlan" FROM PUBLIC;
GRANT SELECT, INSERT ON "NextVisitPlan" TO itopmed_app;
GRANT UPDATE ("dueDate", "serviceIds", "labItems", "note", "status", "usedAppointmentId", "updatedAt") ON "NextVisitPlan" TO itopmed_app;
ALTER TABLE "NextVisitPlan" ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "NextVisitPlan" TO itopmed_app
  USING ("tenantId" = app_current_tenant()) WITH CHECK ("tenantId" = app_current_tenant());

-- 2. DoctorPhrase: a doctor's own ready lines (physiotherapy, and recommendation
--    lines kept by hand), put on the visit sheet with one click. Each row belongs
--    to one doctor in one clinic: nobody else sees or changes it.
CREATE TABLE "DoctorPhrase" (
  "id" UUID NOT NULL,
  "tenantId" UUID NOT NULL,
  "userId" UUID NOT NULL,
  "kind" TEXT NOT NULL,
  "text" TEXT NOT NULL,
  -- Lower-cased, spaces collapsed: the same line is kept once.
  "key" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT (now() AT TIME ZONE 'UTC'),
  CONSTRAINT "DoctorPhrase_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "DoctorPhrase_chk" CHECK ("kind" IN ('physio', 'plan') AND length("text") BETWEEN 2 AND 300 AND length("key") BETWEEN 2 AND 300)
);
CREATE UNIQUE INDEX "DoctorPhrase_tenantId_userId_kind_key_key" ON "DoctorPhrase"("tenantId", "userId", "kind", "key");
ALTER TABLE "DoctorPhrase" ADD CONSTRAINT "DoctorPhrase_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "DoctorPhrase" ADD CONSTRAINT "DoctorPhrase_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
REVOKE ALL ON "DoctorPhrase" FROM PUBLIC;
GRANT SELECT, INSERT, DELETE ON "DoctorPhrase" TO itopmed_app;
ALTER TABLE "DoctorPhrase" ENABLE ROW LEVEL SECURITY;
CREATE POLICY own_rows ON "DoctorPhrase" TO itopmed_app
  USING ("tenantId" = app_current_tenant() AND "userId" = app_current_user())
  WITH CHECK ("tenantId" = app_current_tenant() AND "userId" = app_current_user());

-- 3. PatientFile: a photo or PDF in the patient's card - lab results from another
--    laboratory, ultrasound pictures, discharge papers. Added by staff, or sent by
--    the patient to the clinic's Telegram bot. Never deleted: a wrong one is marked.
CREATE TABLE "PatientFile" (
  "id" UUID NOT NULL,
  "tenantId" UUID NOT NULL,
  "patientId" UUID NOT NULL,
  "kind" TEXT NOT NULL,
  "title" TEXT NOT NULL DEFAULT '',
  "fileName" TEXT NOT NULL,
  "mimeType" TEXT NOT NULL,
  "sizeBytes" INTEGER NOT NULL,
  "sha256" TEXT NOT NULL,
  "content" BYTEA NOT NULL,
  "source" TEXT NOT NULL DEFAULT 'STAFF',
  -- The staff member who added it (NULL: the patient, by Telegram).
  "uploadedById" UUID,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT (now() AT TIME ZONE 'UTC'),
  "removedAt" TIMESTAMP(3),
  "removedById" UUID,
  CONSTRAINT "PatientFile_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "PatientFile_chk" CHECK (
    "kind" IN ('LAB', 'IMAGE', 'OTHER') AND "source" IN ('STAFF', 'TELEGRAM') AND length("title") <= 200 AND length("fileName") <= 200
    AND "mimeType" IN ('image/jpeg', 'image/png', 'image/webp', 'application/pdf')
    AND "sizeBytes" BETWEEN 1 AND 10485760 AND (("source" = 'STAFF') = ("uploadedById" IS NOT NULL))
    AND (("removedAt" IS NULL) = ("removedById" IS NULL))
  )
);
CREATE INDEX "PatientFile_tenantId_patientId_createdAt_idx" ON "PatientFile"("tenantId", "patientId", "createdAt");
ALTER TABLE "PatientFile" ADD CONSTRAINT "PatientFile_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "PatientFile" ADD CONSTRAINT "PatientFile_patientId_fkey" FOREIGN KEY ("patientId") REFERENCES "Patient"("id") ON DELETE CASCADE ON UPDATE CASCADE;
REVOKE ALL ON "PatientFile" FROM PUBLIC;
GRANT SELECT, INSERT ON "PatientFile" TO itopmed_app;
GRANT UPDATE ("removedAt", "removedById") ON "PatientFile" TO itopmed_app;
ALTER TABLE "PatientFile" ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "PatientFile" TO itopmed_app
  USING ("tenantId" = app_current_tenant()) WITH CHECK ("tenantId" = app_current_tenant());
