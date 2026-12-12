-- "I will come" pressed in the clinic's Telegram bot: the desk sees it beside the booking.
-- Covered by the table's existing grants to itopmed_app (not granted to itopmed_portal or itopmed_platform).
ALTER TABLE "Appointment" ADD COLUMN "patientConfirmedAt" TIMESTAMP(3);
