-- The pulse's rhythm as the doctor feels it: 0 = regular (ритмик), 1 = irregular (аритмик).
-- A measurement like the others (VitalSign, existing grants and policies); printed on the visit paper's table.
ALTER TYPE "VitalKind" ADD VALUE 'PULSE_RHYTHM';
