"use client";

import { useTranslations } from "next-intl";
import { useState } from "react";
import { addWorkerAction } from "@/app/structure-actions";
import { Form, SelectField, SubmitButton, TextField } from "@/components/ui/form";

type Option = { value: string; label: string };

/** One form for any workplace: a doctor also gets a field, a cabinet and working hours. */
export function WorkerForm({ slug, workplace, specialty, password, workplaces, specialties, days, dayStart }: { slug: string; workplace: string; specialty: string; password: string; workplaces: Option[]; specialties: Option[]; days: Option[]; dayStart: string }) {
  const t = useTranslations();
  const [place, setPlace] = useState(workplace);
  const doctor = place === "doctor" || place === "head_doctor";
  return (
    <Form action={addWorkerAction}>
      <input type="hidden" name="$slug" value={slug} />
      <div onChange={(e) => {
        const el = e.target as unknown as HTMLSelectElement;
        if (el.name === "workplace") setPlace(el.value);
      }}>
        <SelectField name="workplace" label={t("structure.workplace")} defaultValue={workplace} options={workplaces} />
      </div>
      <TextField name="fullName" label={t("clinic.staff.fullName")} autoComplete="off" required />
      <TextField name="username" label={t("clinic.staff.username")} hint={t("clinic.staff.usernameHint")} autoComplete="off" required />
      <TextField name="password" label={t("clinic.staff.password")} hint={t("clinic.staff.passwordHint")} defaultValue={password} autoComplete="new-password" required />
      {doctor ? (
        <>
          <SelectField name="specialty" label={t("structure.specialty")} hint={t("structure.specialtyHint")} defaultValue={specialty} options={specialties} />
          <TextField name="cabinet" label={t("structure.cabinet")} optionalLabel={t("common.optional")} autoComplete="off" />
          <SelectField name="days" label={t("structure.workDays")} defaultValue="mon_sat" options={days} />
          <div className="grid grid-cols-2 gap-3">
            <TextField name="start" type="time" label={t("structure.from")} defaultValue={dayStart} />
            <TextField name="end" type="time" label={t("structure.to")} defaultValue="18:00" />
          </div>
        </>
      ) : null}
      <SubmitButton full>{t("clinic.staff.add")}</SubmitButton>
    </Form>
  );
}
