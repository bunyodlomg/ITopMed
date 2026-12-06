-- The doctor's "come back on …" becomes a booked visit on that day (the first free time):
-- the desk sees it in that day's queue, the patient gets the usual booking message.
ALTER TYPE "AppointmentSource" ADD VALUE IF NOT EXISTS 'FOLLOW_UP';

-- The visit that asked for it (moved or cancelled when the doctor changes or clears the date).
-- Covered by the table's existing grants to itopmed_app (not granted to itopmed_portal or itopmed_platform).
ALTER TABLE "Appointment" ADD COLUMN "returnOfEncounterId" UUID;
CREATE INDEX "Appointment_returnOfEncounterId_idx" ON "Appointment"("returnOfEncounterId");
