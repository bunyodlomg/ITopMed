-- Speed only: nothing about who may see what changes here (no policy, grant or trigger is touched).

-- "My patients": the doctor's latest visits; the bills list: the newest bills of every status.
CREATE INDEX "Encounter_tenantId_doctorProfileId_startedAt_idx" ON "Encounter"("tenantId", "doctorProfileId", "startedAt");
CREATE INDEX "Invoice_tenantId_createdAt_idx" ON "Invoice"("tenantId", "createdAt");
