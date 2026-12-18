import { Bandage, Beaker, Droplets, FlaskConical, FlaskRound, Hand, Package2, Pill, Pipette, Shapes, SprayCan, Syringe, Tablets, Wind, type LucideIcon } from "lucide-react";
import type { MedicineForm } from "@/lib/medicines";

const ICONS: Record<MedicineForm, LucideIcon> = {
  tablet: Tablets,
  capsule: Pill,
  syrup: FlaskConical,
  suspension: FlaskRound,
  drops: Pipette,
  injection: Syringe,
  infusion: Droplets,
  ointment: Hand,
  cream: Hand,
  gel: Hand,
  spray: SprayCan,
  inhaler: Wind,
  powder: Package2,
  suppository: Pill,
  patch: Bandage,
  solution: Beaker,
  other: Shapes,
};

/** The picture of a medicine's form (tablet, syrup, ampoule…); decorative, the form's name always stands beside it. */
export function MedicineFormIcon({ form, className }: { form: string; className?: string }) {
  const I = ICONS[form as MedicineForm] ?? Pill;
  return <I aria-hidden className={className} strokeWidth={1.75} />;
}
