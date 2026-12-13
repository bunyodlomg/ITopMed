-- The doctor's choice: a study paper prints the whole blank (lines and table rows left empty
-- stay, as on the clinic's printed form) or only what was filled. DoctorProfile has table-level
-- grants, so the new column needs none of its own.
ALTER TABLE "DoctorProfile" ADD COLUMN "paperFullBlank" BOOLEAN NOT NULL DEFAULT true;
