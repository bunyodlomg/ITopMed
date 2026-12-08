-- What a doctor took off their own learned lists on the visit sheet: a treatment
-- ("My treatments", keyed by the diagnosis wording) or a medicine ("Your most
-- prescribed", keyed by the medicine's name). Keys are lower-cased and trimmed.
-- Each row belongs to one doctor in one clinic: only that doctor sees or adds it.
CREATE TABLE "HiddenSuggestion" (
  "id" UUID NOT NULL,
  "tenantId" UUID NOT NULL,
  "userId" UUID NOT NULL,
  "kind" TEXT NOT NULL,
  "key" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT (now() AT TIME ZONE 'UTC'),
  CONSTRAINT "HiddenSuggestion_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "HiddenSuggestion_chk" CHECK ("kind" IN ('treatment', 'medicine') AND length("key") BETWEEN 1 AND 300)
);
CREATE UNIQUE INDEX "HiddenSuggestion_tenantId_userId_kind_key_key" ON "HiddenSuggestion"("tenantId", "userId", "kind", "key");
ALTER TABLE "HiddenSuggestion" ADD CONSTRAINT "HiddenSuggestion_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "HiddenSuggestion" ADD CONSTRAINT "HiddenSuggestion_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Holds diagnosis wording: clinic role only (never platform, never portal), own rows only.
REVOKE ALL ON "HiddenSuggestion" FROM PUBLIC;
GRANT SELECT, INSERT ON "HiddenSuggestion" TO itopmed_app;
ALTER TABLE "HiddenSuggestion" ENABLE ROW LEVEL SECURITY;
CREATE POLICY own_rows ON "HiddenSuggestion" TO itopmed_app
  USING ("tenantId" = app_current_tenant() AND "userId" = app_current_user())
  WITH CHECK ("tenantId" = app_current_tenant() AND "userId" = app_current_user());
