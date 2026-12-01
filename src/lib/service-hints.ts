/**
 * Desk hints from service names (nothing is blocked).
 *
 * Services that only make sense for one sex, recognised from the service name
 * (Latin or Cyrillic Uzbek, Russian): the desk shows them last and marked for a
 * patient of the other sex, so "Prostata UTT" is not ticked for a woman by mistake.
 * Only a hint for the person at the desk - nothing is blocked.
 */
const FEMALE = /bachadon|homilador|tuxumdon|ginekolog|ayollar|sut bez|kolposkop|бачадон|ҳомиладор|хомиладор|тухумдон|гинеколог|аёллар|сут без|матк|беремен|яичник|женск|молочн|кольпоскоп/i;
const MALE = /prostat|yorg['ʻ‘’]?oq|moyak|erkaklar|urolog-androlog|androlog|простат|ёрғоқ|ёргоқ|мояк|эркаклар|мошонк|яичк|мужск|андролог/i;

export function serviceSex(name: string): "FEMALE" | "MALE" | null {
  const f = FEMALE.test(name);
  const m = MALE.test(name);
  return f === m ? null : f ? "FEMALE" : "MALE";
}

/** True when the service is meant only for the other sex than the patient's. */
export function otherSexService(name: string, patientSex: string | null | undefined): boolean {
  if (patientSex !== "FEMALE" && patientSex !== "MALE") return false;
  const s = serviceSex(name);
  return s !== null && s !== patientSex;
}

/** An ECG service ("EKG", "ЭКГ"), not the echo ("EhoKG", "ЭхоКГ"). */
export function isEcg(name: string): boolean {
  return /(^|[^\p{L}])(ekg|экг|ecg)([^\p{L}]|$)/iu.test(name);
}

const ECHO = /eho\s*kg|exo\s*kg|эхо\s*кг|эхокардио|exokardio|ehokardio|echocardio/i;

/** Echocardiography chosen without an ECG: the clinic's price list says the ECG is required with it. */
export function echoWithoutEcg(chosenNames: string[]): boolean {
  return chosenNames.some((n) => ECHO.test(n)) && !chosenNames.some(isEcg);
}
