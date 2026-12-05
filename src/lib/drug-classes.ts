import { searchText } from "./search-text";

/**
 * Pharmacological groups for the doctor's statistics ("what share of my
 * patients takes a beta-blocker, an anticoagulant…"). A group the clinic set
 * on the medicine in its catalog always wins; otherwise the active substance
 * (INN), or the trade name, is matched against these stems. Matching uses
 * searchText, so Latin and Cyrillic spellings ("бисопролол") meet.
 * This is a lookup of well-known substances, not a clinical rule.
 */
export const DRUG_CLASSES = [
  { key: "betaBlocker", stems: ["bisoprolol", "metoprolol", "karvedilol", "nebivolol", "atenolol", "propranolol", "bisogamma", "konkor", "egilok", "betaloc", "nebilet", "koronal"] },
  { key: "arb", stems: ["lozartan", "valsartan", "telmisartan", "irbesartan", "kandesartan", "olmesartan", "azilsartan", "lorista", "kozaar", "diovan", "mikardis"] },
  { key: "arni", stems: ["sakubitril", "entresto", "yuperio"] },
  { key: "ace", stems: ["enalapril", "lizinopril", "perindopril", "ramipril", "kaptopril", "zofenopril", "fozinopril", "kvinapril", "prestarium", "diroton", "enap", "kapoten", "hartil"] },
  { key: "ccb", stems: ["amlodipin", "nifedipin", "lerkanidipin", "felodipin", "verapamil", "diltiazem", "normodipin", "norvask", "kordafen", "corinfar", "korinfar"] },
  { key: "diuretic", stems: ["torasemid", "furosemid", "indapamid", "gidrohlorotiazid", "hidrohlorotiazid", "gidrohlortiazid", "spironolakton", "eplerenon", "veroshpiron", "trigrim", "diuver", "lasiks", "arifon", "hlortalidon", "inspra"] },
  { key: "statin", stems: ["atorvastatin", "rozuvastatin", "simvastatin", "pravastatin", "pitavastatin", "atoris", "krestor", "rozukard", "torvakard", "liprimar", "ezetimib"] },
  { key: "antiplatelet", stems: ["aspirin", "atsetilsalitsil", "asetilsalisil", "klopidogrel", "tikagrelor", "prasugrel", "kardiomagnil", "trombo ass", "plaviks", "zilt", "brilinta", "trombonet"] },
  { key: "anticoagulant", stems: ["varfarin", "rivaroksaban", "apiksaban", "dabigatran", "edoksaban", "geparin", "enoksaparin", "ksarelto", "eliquis", "eliks", "pradaksa", "kleksan", "fraksiparin"] },
  { key: "nitrate", stems: ["nitroglitserin", "nitrogliserin", "izosorbid", "monosan", "kardiket", "nitromint", "molsidomin"] },
  { key: "antiarrhythmic", stems: ["amiodaron", "kordaron", "propafenon", "sotalol", "allapinin", "digoksin"] },
  { key: "sglt2", stems: ["empagliflozin", "dapagliflozin", "kanagliflozin", "jardins", "forsiga"] },
  { key: "metabolic", stems: ["trimetazidin", "meldoniy", "mildronat", "preduktal", "ranolazin", "ivabradin", "koraksan"] },
  { key: "antidiabetic", stems: ["metformin", "gliklazid", "glimepirid", "sitagliptin", "vildagliptin", "insulin", "siofor", "glyukofaj", "diabeton", "amaril"] },
  { key: "ppi", stems: ["omeprazol", "pantoprazol", "ezomeprazol", "rabeprazol", "lansoprazol", "nolpaza", "omez"] },
] as const;

export type DrugClassKey = (typeof DRUG_CLASSES)[number]["key"];

const INDEX = DRUG_CLASSES.map((c) => ({ key: c.key, stems: c.stems.map((s) => searchText(s)) }));

/** The groups a prescription belongs to ("Ko-Diovan" = ARB + diuretic); empty when none is known. */
export function drugClasses(drug: string, inn?: string | null): DrugClassKey[] {
  const text = ` ${searchText([drug, inn].filter(Boolean).join(" "))} `;
  return INDEX.filter((c) => c.stems.some((s) => text.includes(s))).map((c) => c.key);
}
