/**
 * The laboratory order blank (the DIATEST form the clinic used on paper): the
 * groups and tests in the order of the paper, in three columns like the paper.
 * Names are in the message catalogs (labCatalog.groups / .tests / .variants) in
 * every language; a clinic's lab test (a LAB_TEST service) belongs to this
 * blank when its code is "LAB.<CODE>" or "LAB.<CODE>.<VARIANT>" (e.g. LAB.TOXO.IGM).
 */

export type LabVariant = "avid" | "igm" | "igg" | "iga";

export interface LabCatalogGroup {
  group: string;
  /** Column of the paper blank (1–3). */
  column: 1 | 2 | 3;
  tests: readonly { code: string; variants?: readonly LabVariant[] }[];
}

export const LAB_CATALOG: readonly LabCatalogGroup[] = [
  { group: "cbc", column: 1, tests: [{ code: "cbc" }, { code: "esr" }] },
  { group: "urine", column: 1, tests: [{ code: "ua" }, { code: "nechiporenko" }, { code: "urine_bile" }, { code: "urine_electro" }] },
  { group: "blood_group", column: 1, tests: [{ code: "abo_rh" }, { code: "rh_ab" }] },
  { group: "rheum", column: 1, tests: [{ code: "rf" }, { code: "crp" }, { code: "aso" }] },
  { group: "lipid", column: 1, tests: [{ code: "chol" }, { code: "hdl" }, { code: "ldl" }, { code: "vldl" }, { code: "tg" }, { code: "athero" }] },
  { group: "electrolytes", column: 1, tests: [{ code: "iron" }, { code: "k" }, { code: "na" }, { code: "ca" }, { code: "phos" }, { code: "mg" }] },
  { group: "covid", column: 1, tests: [{ code: "covid_pcr" }, { code: "covid_ab", variants: ["igm", "igg"] }, { code: "covid_ag" }, { code: "pct" }, { code: "ferritin" }, { code: "ddimer" }] },
  { group: "coag", column: 1, tests: [{ code: "pt" }, { code: "aptt" }, { code: "fibrinogen" }, { code: "inr" }, { code: "pti" }, { code: "clotting" }] },
  { group: "hepatitis", column: 1, tests: [{ code: "hav" }, { code: "hbsag" }, { code: "hcv_ab" }, { code: "hdv_ab" }, { code: "hep_set" }] },
  { group: "express", column: 1, tests: [{ code: "brucella" }, { code: "hiv" }, { code: "rw" }, { code: "ecg" }] },
  { group: "biochem", column: 2, tests: [{ code: "protein" }, { code: "nitrogen" }, { code: "albumin" }, { code: "globulin" }, { code: "glucose" }, { code: "bili" }, { code: "alt" }, { code: "ast" }, { code: "ck" }, { code: "ckmb" }, { code: "ldh" }, { code: "urea" }, { code: "creat" }, { code: "uric" }, { code: "hba1c" }, { code: "alp" }, { code: "acp" }, { code: "thymol" }, { code: "amylase" }, { code: "lipase" }, { code: "ggt" }, { code: "resid_n" }, { code: "hb" }, { code: "na_ion" }, { code: "k_ion" }, { code: "cl_ion" }, { code: "ca_ion" }, { code: "ph" }] },
  { group: "torch", column: 2, tests: [{ code: "toxo", variants: ["avid", "igm", "igg"] }, { code: "cmv", variants: ["avid", "igm", "igg"] }, { code: "rubella", variants: ["avid", "igm", "igg"] }, { code: "hsv", variants: ["avid", "igm", "igg"] }, { code: "chlam_t", variants: ["igm", "igg"] }, { code: "myco_h", variants: ["igm", "igg"] }, { code: "urea_pl", variants: ["igm", "igg"] }, { code: "ebv", variants: ["avid", "igm", "igg"] }] },
  { group: "infect", column: 2, tests: [{ code: "chlam_p", variants: ["igm", "igg"] }, { code: "myco_p", variants: ["igm", "igg"] }, { code: "hpylori", variants: ["iga", "igg"] }] },
  { group: "tumor", column: 2, tests: [{ code: "afp" }, { code: "cea" }, { code: "psa" }, { code: "psa_free" }, { code: "ca153" }, { code: "ca199" }, { code: "ca125" }, { code: "ca724" }, { code: "hcg_free" }, { code: "nse" }, { code: "he4" }, { code: "roma" }, { code: "tg_tumor" }, { code: "s100" }, { code: "calcitonin" }] },
  { group: "immuno", column: 2, tests: [{ code: "ig_amg" }, { code: "ige" }, { code: "immunogram" }] },
  { group: "parasites", column: 2, tests: [{ code: "giardia" }, { code: "ascaris" }, { code: "echino" }] },
  { group: "hormones", column: 3, tests: [{ code: "cortisol" }, { code: "progest" }, { code: "prolactin" }, { code: "lh" }, { code: "fsh" }, { code: "estradiol" }, { code: "estriol" }, { code: "gh" }, { code: "igf1" }, { code: "tsh" }, { code: "tsh_us" }, { code: "ft3" }, { code: "ft4" }, { code: "t3" }, { code: "t4" }, { code: "testo" }, { code: "testo_free" }, { code: "dheas" }, { code: "insulin" }, { code: "hcg" }, { code: "ohp17" }, { code: "atg" }, { code: "thyroglob" }, { code: "atpo" }, { code: "cpep" }, { code: "acth" }, { code: "pth" }, { code: "vitd" }, { code: "b12" }, { code: "amh" }] },
  { group: "panels", column: 3, tests: [{ code: "liver_set" }, { code: "torch_igg" }, { code: "torch_igm" }, { code: "thyr_free" }, { code: "thyr_total" }, { code: "electro_set" }, { code: "coag_set" }] },
  { group: "pcr", column: 3, tests: [{ code: "hbv_ql" }, { code: "hbv_qn" }, { code: "hcv_ql" }, { code: "hcv_qn" }, { code: "hcv_gt" }, { code: "hdv_ql" }, { code: "hdv_qn" }, { code: "pcr_toxo" }, { code: "pcr_cmv" }, { code: "pcr_hsv" }, { code: "pcr_chlam" }, { code: "pcr_myco" }, { code: "pcr_urea" }, { code: "hpv" }, { code: "ana" }, { code: "ama" }, { code: "tacro" }, { code: "pcr_hp" }, { code: "hla_b27" }, { code: "pcr_ebv" }, { code: "femoflor" }] },
  { group: "preop", column: 3, tests: [{ code: "preop" }] },
  { group: "sets", column: 3, tests: [{ code: "set_thy5" }, { code: "set_thy3" }, { code: "set_thyf" }, { code: "set_fem1" }, { code: "set_fem2" }] },
];

export const LAB_CODE_PREFIX = "LAB.";

/** The service code of a catalog test (or one of its IgM/IgG/avidity variants). */
export function labServiceCode(code: string, variant?: LabVariant): string {
  return `${LAB_CODE_PREFIX}${code}${variant ? `.${variant}` : ""}`.toUpperCase();
}

/** Every orderable item of the blank: one per test, or one per variant. */
export function labCatalogItems(): { group: string; code: string; variant?: LabVariant; serviceCode: string }[] {
  return LAB_CATALOG.flatMap((g) =>
    g.tests.flatMap((t) => (t.variants?.length ? t.variants.map((v) => ({ group: g.group, code: t.code, variant: v, serviceCode: labServiceCode(t.code, v) })) : [{ group: g.group, code: t.code, serviceCode: labServiceCode(t.code) }])),
  );
}

/** The key a referral stores for an item: "cbc", "toxo.igm". */
export function labItemKey(code: string, variant?: LabVariant): string {
  return variant ? `${code}.${variant}` : code;
}

/** Every key a referral may hold. */
export function labCatalogKeys(): string[] {
  return labCatalogItems().map((i) => labItemKey(i.code, i.variant));
}

/** An item's printed name ("Toxoplasma gondii IgM"). */
export function labItemName(key: string, t: Tr): string {
  const [code, variant] = key.split(".");
  const name = t(`labCatalog.tests.${code}`);
  return variant ? `${name} ${t(`labCatalog.variants.${variant}`)}` : name;
}

const BY_SERVICE_CODE = new Map(labCatalogItems().map((i) => [i.serviceCode, i]));

/** The catalog test a service code stands for (null for the clinic's own tests). */
export function catalogItem(serviceCode: string) {
  return BY_SERVICE_CODE.get(serviceCode.toUpperCase()) ?? null;
}

/** A translator with plain keys (next-intl's `t`). */
type Tr = (key: string) => string;

/** A lab test's name in the reader's language: the blank's name when it is a catalog test, else the clinic's own name. */
export function labTestName(service: { code: string; name: string }, t: Tr): string {
  const item = catalogItem(service.code);
  if (!item) return service.name;
  const name = t(`labCatalog.tests.${item.code}`);
  return item.variant ? `${name} ${t(`labCatalog.variants.${item.variant}`)}` : name;
}
