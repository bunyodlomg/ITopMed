-- A doctor's own archive patients ("Mine" list, care relationship) without reading thousands of papers.
CREATE INDEX "ImportedPaper_tenantId_createdById_patientId_paperDate_idx" ON "ImportedPaper"("tenantId", "createdById", "patientId", "paperDate");
