-- The clinic owner removes ONE patient (e.g. entered by mistake or twice), with
-- everything that hangs on that patient: queue entries, visits, notes, results,
-- prescriptions, invoices and their payments, portal and Telegram links.
-- Same rules as app_purge_patients (20261122150000): the app role still has no
-- DELETE on clinical tables; only this function (run as the table owner) may
-- delete, only in the caller's own clinic, only when the caller is an ACTIVE
-- clinic owner, and only a patient of that clinic. Guard triggers are switched
-- off inside this transaction only (ALTER TABLE holds an exclusive lock until
-- commit). The audit trail (ids only) is kept and records the removal.

CREATE FUNCTION app_delete_patient(p_patient uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = public AS $fn$
DECLARE
  v_tenant uuid := app_current_tenant();
  v_actor  uuid := app_current_user();
  v_counts jsonb := '{}'::jsonb;
  v_n      bigint;
BEGIN
  IF v_tenant IS NULL OR v_actor IS NULL OR p_patient IS NULL THEN RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501'; END IF;
  IF NOT EXISTS (
    SELECT 1 FROM "Membership" m
      JOIN "MembershipRole" mr ON mr."membershipId" = m.id
      JOIN "Role" r ON r.id = mr."roleId"
     WHERE m."tenantId" = v_tenant AND m."userId" = v_actor AND m.status = 'ACTIVE' AND r.key = 'clinic_owner' AND r."tenantId" = v_tenant
  ) THEN RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501'; END IF;
  IF NOT EXISTS (SELECT 1 FROM "Patient" WHERE id = p_patient AND "tenantId" = v_tenant) THEN
    RAISE EXCEPTION 'not_found' USING ERRCODE = 'P0002';
  END IF;

  ALTER TABLE "ClinicalNote" DISABLE TRIGGER clinical_note_guard;
  ALTER TABLE "Invoice" DISABLE TRIGGER invoice_guard;
  ALTER TABLE "InvoiceLine" DISABLE TRIGGER invoice_line_guard;
  ALTER TABLE "LabOrder" DISABLE TRIGGER lab_order_guard;
  ALTER TABLE "LabResult" DISABLE TRIGGER lab_result_guard;
  ALTER TABLE "Prescription" DISABLE TRIGGER prescription_guard;
  ALTER TABLE "DentalChartEntry" DISABLE TRIGGER dental_chart_no_change;
  ALTER TABLE "StockMovement" DISABLE TRIGGER stock_movement_no_change;

  -- Laboratory
  DELETE FROM "LabResult" r USING "LabOrderItem" i, "LabOrder" o
   WHERE r."orderItemId" = i.id AND i."orderId" = o.id AND o."tenantId" = v_tenant AND o."patientId" = p_patient;
  DELETE FROM "LabOrderItem" i USING "LabOrder" o WHERE i."orderId" = o.id AND o."tenantId" = v_tenant AND o."patientId" = p_patient;
  DELETE FROM "LabOrder" WHERE "tenantId" = v_tenant AND "patientId" = p_patient;
  -- Money (the cash shifts stay: they belong to the cashier, not the patient)
  DELETE FROM "Refund" f USING "Invoice" v WHERE f."invoiceId" = v.id AND v."tenantId" = v_tenant AND v."patientId" = p_patient;
  DELETE FROM "Payment" p USING "Invoice" v WHERE p."invoiceId" = v.id AND v."tenantId" = v_tenant AND v."patientId" = p_patient;
  DELETE FROM "InvoiceLine" l USING "Invoice" v WHERE l."invoiceId" = v.id AND v."tenantId" = v_tenant AND v."patientId" = p_patient;
  DELETE FROM "Invoice" WHERE "tenantId" = v_tenant AND "patientId" = p_patient;
  GET DIAGNOSTICS v_n = ROW_COUNT; v_counts := v_counts || jsonb_build_object('invoices', v_n);
  -- Clinical record
  DELETE FROM "ClinicalNoteAmendment" a USING "ClinicalNote" n WHERE a."noteId" = n.id AND n."tenantId" = v_tenant AND n."patientId" = p_patient;
  DELETE FROM "ClinicalNote" WHERE "tenantId" = v_tenant AND "patientId" = p_patient;
  DELETE FROM "Diagnosis" WHERE "tenantId" = v_tenant AND "patientId" = p_patient;
  DELETE FROM "VitalSign" WHERE "tenantId" = v_tenant AND "patientId" = p_patient;
  DELETE FROM "Prescription" WHERE "tenantId" = v_tenant AND "patientId" = p_patient;
  DELETE FROM "DentalChartEntry" WHERE "tenantId" = v_tenant AND "patientId" = p_patient;
  DELETE FROM "VisitCheckIn" WHERE "tenantId" = v_tenant AND "patientId" = p_patient;
  DELETE FROM "DiagnosticFile" f USING "DiagnosticResult" d WHERE f."resultId" = d.id AND d."tenantId" = v_tenant AND d."patientId" = p_patient;
  DELETE FROM "DiagnosticResult" WHERE "tenantId" = v_tenant AND "patientId" = p_patient;
  DELETE FROM "NursingRecord" WHERE "tenantId" = v_tenant AND "patientId" = p_patient;
  DELETE FROM "PatientHistory" WHERE "tenantId" = v_tenant AND "patientId" = p_patient;
  DELETE FROM "Allergy" WHERE "tenantId" = v_tenant AND "patientId" = p_patient;
  DELETE FROM "DispensaryPlan" WHERE "tenantId" = v_tenant AND "patientId" = p_patient;
  DELETE FROM "PatientReading" WHERE "tenantId" = v_tenant AND "patientId" = p_patient;
  -- Messages, portal, Telegram
  DELETE FROM "Notification" WHERE "tenantId" = v_tenant AND "patientId" = p_patient;
  DELETE FROM "TelegramLinkCode" WHERE "tenantId" = v_tenant AND "patientId" = p_patient;
  DELETE FROM "TelegramLink" WHERE "tenantId" = v_tenant AND "patientId" = p_patient;
  DELETE FROM "PatientSession" s USING "PatientAccount" a WHERE s."accountId" = a.id AND a."tenantId" = v_tenant AND a."patientId" = p_patient;
  DELETE FROM "PatientAccount" WHERE "tenantId" = v_tenant AND "patientId" = p_patient;
  -- Stock dispensed to the patient stays in the stock log, without the patient.
  UPDATE "StockMovement" SET "patientId" = NULL WHERE "tenantId" = v_tenant AND "patientId" = p_patient;
  -- Visits and the queue
  DELETE FROM "Encounter" WHERE "tenantId" = v_tenant AND "patientId" = p_patient;
  GET DIAGNOSTICS v_n = ROW_COUNT; v_counts := v_counts || jsonb_build_object('encounters', v_n);
  DELETE FROM "Appointment" WHERE "tenantId" = v_tenant AND "patientId" = p_patient;
  GET DIAGNOSTICS v_n = ROW_COUNT; v_counts := v_counts || jsonb_build_object('appointments', v_n);
  -- The patient
  DELETE FROM "PatientConsent" WHERE "tenantId" = v_tenant AND "patientId" = p_patient;
  DELETE FROM "PatientIdentifier" WHERE "tenantId" = v_tenant AND "patientId" = p_patient;
  DELETE FROM "Patient" WHERE "tenantId" = v_tenant AND id = p_patient;

  ALTER TABLE "ClinicalNote" ENABLE TRIGGER clinical_note_guard;
  ALTER TABLE "Invoice" ENABLE TRIGGER invoice_guard;
  ALTER TABLE "InvoiceLine" ENABLE TRIGGER invoice_line_guard;
  ALTER TABLE "LabOrder" ENABLE TRIGGER lab_order_guard;
  ALTER TABLE "LabResult" ENABLE TRIGGER lab_result_guard;
  ALTER TABLE "Prescription" ENABLE TRIGGER prescription_guard;
  ALTER TABLE "DentalChartEntry" ENABLE TRIGGER dental_chart_no_change;
  ALTER TABLE "StockMovement" ENABLE TRIGGER stock_movement_no_change;
  RETURN v_counts;
END $fn$;

REVOKE ALL ON FUNCTION app_delete_patient(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app_delete_patient(uuid) TO itopmed_app;

-- ---------- Administrator changes a member's login ---------------------------
-- The same guardrails as app_set_member_password: the caller manages staff in
-- this clinic, the member is in this clinic, the owner's login only by an owner,
-- never one's own (that goes through the own-row update with the current
-- password), never someone who also works in another clinic (the login is
-- global). The member's sessions are signed out.
CREATE FUNCTION app_set_member_login(p_user uuid, p_username text) RETURNS text
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = public AS $fn$
DECLARE
  v_tenant uuid := app_current_tenant();
  v_actor  uuid := app_current_user();
  v_now    timestamp(3) := now() AT TIME ZONE 'UTC';
  v_login  text := lower(trim(p_username));
BEGIN
  IF v_tenant IS NULL OR v_actor IS NULL OR p_user IS NULL OR p_user = v_actor THEN RETURN 'forbidden'; END IF;
  IF v_login IS NULL OR v_login !~ '^[a-z0-9][a-z0-9._@+-]{2,63}$' THEN RETURN 'invalid'; END IF;
  IF NOT EXISTS (
    SELECT 1 FROM "Membership" m
      JOIN "MembershipRole" mr ON mr."membershipId" = m.id
      JOIN "RolePermission" rp ON rp."roleId" = mr."roleId"
     WHERE m."tenantId" = v_tenant AND m."userId" = v_actor AND m.status = 'ACTIVE' AND rp.permission = 'staff.manage'
  ) THEN RETURN 'forbidden'; END IF;
  IF NOT EXISTS (SELECT 1 FROM "Membership" WHERE "tenantId" = v_tenant AND "userId" = p_user AND status <> 'REMOVED') THEN
    RETURN 'not_found';
  END IF;
  IF EXISTS (
    SELECT 1 FROM "Membership" m JOIN "MembershipRole" mr ON mr."membershipId" = m.id JOIN "Role" r ON r.id = mr."roleId"
     WHERE m."tenantId" = v_tenant AND m."userId" = p_user AND r.key = 'clinic_owner'
  ) AND NOT EXISTS (
    SELECT 1 FROM "Membership" m JOIN "MembershipRole" mr ON mr."membershipId" = m.id JOIN "Role" r ON r.id = mr."roleId"
     WHERE m."tenantId" = v_tenant AND m."userId" = v_actor AND m.status = 'ACTIVE' AND r.key = 'clinic_owner'
  ) THEN RETURN 'owner_only'; END IF;
  IF EXISTS (SELECT 1 FROM "Membership" WHERE "userId" = p_user AND "tenantId" <> v_tenant AND status <> 'REMOVED') THEN
    RETURN 'other_clinics';
  END IF;
  IF EXISTS (SELECT 1 FROM "User" WHERE username = v_login AND id <> p_user) THEN RETURN 'taken'; END IF;
  UPDATE "User" SET username = v_login, "updatedAt" = v_now WHERE id = p_user;
  UPDATE "Session" SET "revokedAt" = v_now WHERE "userId" = p_user AND "revokedAt" IS NULL;
  RETURN 'ok';
END $fn$;

REVOKE ALL ON FUNCTION app_set_member_login(uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app_set_member_login(uuid, text) TO itopmed_app;
