import type { ServiceKind } from "@/generated/prisma/client";
import type { ModuleKey } from "@/server/modules/catalog";
import type { Specialty } from "@/server/scheduling/specialties";
import type { DiagnosticKindKey } from "@/lib/diagnostics";
import cardiology from "./cardiology.json";

/**
 * What a department of one field needs on its first day: its services, the forms filled in for them, the
 * visit note, medicines and laboratory tests. The cardiology set and the ultrasound forms are the ones a
 * working cardiology centre uses every day (tests/kits.test.ts keeps them identical to its own); the
 * other fields have forms with empty places. No clinical norms are invented here: where a set has none,
 * the clinic writes its own. Prices are 0 = "not set", so nothing can be billed at a price nobody chose.
 *
 * Texts are Uzbek (Latin; a clinic working in Cyrillic or Russian gets them in Cyrillic, see `forLocale`).
 */
export interface KitService {
  code: string;
  kind: ServiceKind;
  minutes: number;
  name: { uz: string; ru: string; en: string };
  /** Names of the forms that open for this service. */
  forms?: string[];
  /** Laboratory: what is measured, with its unit (numbers only, as the laboratory screen takes them). */
  analytes?: { name: string; unit: string }[];
}
export interface KitForm {
  name: string;
  study: DiagnosticKindKey;
  fields: string;
  body: string;
  conclusion?: string;
  refs?: string;
}
export type NoteSections = { complaints?: string; history?: string; examination?: string; assessment?: string; plan?: string };
export interface Kit {
  key: Specialty;
  services: KitService[];
  forms: KitForm[];
  notes: { name: string; sections: NoteSections }[];
  documents: { name: string; specialty?: string; body: string }[];
  medicines: Record<string, unknown>[];
  modules: ModuleKey[];
}

const s = (code: string, kind: ServiceKind, minutes: number, uz: string, ru: string, en: string, more: Pick<KitService, "forms" | "analytes"> = {}): KitService => ({ code, kind, minutes, name: { uz, ru, en }, ...more });
const a = (list: string): { name: string; unit: string }[] => list.split(";").map((x) => x.split("|")).map(([name, unit]) => ({ name: name!.trim(), unit: (unit ?? "").trim() }));

const CENTRE_FORMS = cardiology.diagnosticTemplates as (KitForm & { service?: string })[];
const centre = (...names: string[]): KitForm[] =>
  names.map((n) => {
    const f = CENTRE_FORMS.find((x) => x.name === n);
    if (!f) throw new Error(`Kit form not found: ${n}`);
    return { name: f.name, study: f.study, fields: f.fields, body: f.body, conclusion: f.conclusion, refs: f.refs };
  });

const F = {
  preg1: "УТТ: Хомиладорлик I уч ойлиги",
  preg2: "УТТ: Хомиладорлик II–III уч ойлиги",
  scrotum: "УТТ: Ёрғоқ",
  uterus: "УТТ: Бачадон ва ортиқлари",
  kidneys: "УТТ: Буйраклар ва простата",
  thyroid: "УТТ: Қалқонсимон без",
  stomach: "УТТ: Ошқозон ва 12 бармоқ ичак",
  abdomenF: "УТТ: Қорин бўшлиғи умумий (аёллар)",
  abdomenM: "УТТ: Қорин бўшлиғи умумий (эркаклар)",
  digestive: "УТТ: Хазм системаси",
  echo: "Трансторакал эхокардиография текшируви",
  ecg: "ЭКГ (электрокардиография)",
  surface: "УТТ: Юза аъзолар",
} as const;

const US = {
  abdomen: s("US-ABD", "IMAGING", 20, "Umumiy qorin bo'shlig'i a'zolari UTT", "УЗИ органов брюшной полости", "Abdominal ultrasound", { forms: [F.abdomenF, F.abdomenM] }),
  digestive: s("US-DIG", "IMAGING", 15, "Hazm tizimi UTT (jigar, o't pufagi, oshqozon osti bezi, taloq)", "УЗИ печени, желчного пузыря, поджелудочной железы и селезёнки", "Ultrasound of liver, gallbladder, pancreas and spleen", { forms: [F.digestive] }),
  kidneys: s("US-KID", "IMAGING", 15, "Buyrak, siydik chiqarish tizimi va siydik pufagi UTT", "УЗИ почек и мочевого пузыря", "Kidney and bladder ultrasound", { forms: [F.kidneys] }),
  prostate: s("URO-US", "IMAGING", 15, "Prostata bezi va siydik pufagi UTT", "УЗИ простаты и мочевого пузыря", "Prostate and bladder ultrasound"),
  uterus: s("GYN-US", "IMAGING", 15, "Bachadon va ortiqlari + siydik pufagi UTT", "УЗИ матки, придатков и мочевого пузыря", "Uterus, adnexa and bladder ultrasound", { forms: [F.uterus] }),
  preg1: s("OB-US-1", "IMAGING", 20, "Homiladorlik 4–12 hafta UTT", "УЗИ беременности, 4–12 недель", "Pregnancy ultrasound, 4–12 weeks", { forms: [F.preg1] }),
  preg2: s("OB-US", "IMAGING", 25, "Homiladorlik 12–40 hafta UTT", "УЗИ беременности, 12–40 недель", "Pregnancy ultrasound, 12–40 weeks", { forms: [F.preg2] }),
  thyroid: s("ENDO-THYROID-US", "IMAGING", 15, "Qalqonsimon bez UTT", "УЗИ щитовидной железы", "Thyroid ultrasound", { forms: [F.thyroid] }),
  scrotum: s("US-SCR", "IMAGING", 15, "Yorg'oq UTT", "УЗИ мошонки", "Scrotal ultrasound", { forms: [F.scrotum] }),
  stomach: s("US-STOM", "IMAGING", 15, "Oshqozon va 12 barmoq ichak UTT", "УЗИ желудка и двенадцатиперстной кишки", "Stomach and duodenum ultrasound", { forms: [F.stomach] }),
  surface: s("US-SURF", "IMAGING", 15, "Yuza a'zolar UTT", "УЗИ поверхностных органов", "Superficial organ ultrasound", { forms: [F.surface] }),
};
const ECHO = s("CARD-ECHO", "IMAGING", 30, "EhoKG (transtorakal)", "ЭхоКГ (трансторакальная)", "Echocardiography (transthoracic)", { forms: [F.echo] });
const ECG = s("ECG", "PROCEDURE", 15, "EKG", "ЭКГ", "ECG", { forms: [F.ecg] });
const CBC = s("LAB-CBC", "LAB_TEST", 10, "Umumiy qon tahlili (21 ko'rsatkich)", "Общий анализ крови (21 показатель)", "Complete blood count (21 parameters)", {
  analytes: a("WBC (leykotsitlar)|10⁹/l; RBC (eritrotsitlar)|10¹²/l; HGB (gemoglobin)|g/l; HCT (gematokrit)|%; MCV|fl; MCH|pg; MCHC|g/l; RDW-CV|%; RDW-SD|fl; PLT (trombotsitlar)|10⁹/l; MPV|fl; PDW|%; PCT|%; LYM%|%; LYM#|10⁹/l; MID%|%; MID#|10⁹/l; GRAN%|%; GRAN#|10⁹/l; P-LCR|%; ECHT (SOE)|mm/soat"),
});

const note = (name: string, sections: NoteSections) => ({ name, sections });
const NONE = { forms: [], documents: [], medicines: [], modules: [] as ModuleKey[] };

export const KITS: readonly Kit[] = [
  {
    // The whole program of the working centre: its 13 forms, visit note, papers, services and medicine list.
    key: "cardiology",
    services: [s("CARD-CONSULT", "CONSULTATION", 20, "Kardiolog ko'ruvi", "Приём кардиолога", "Cardiologist visit"), ECG, ECHO, US.abdomen, US.digestive, US.kidneys, US.prostate, US.uterus, US.preg1, US.preg2, US.thyroid, US.scrotum, CBC],
    forms: centre(...CENTRE_FORMS.map((f) => f.name)),
    notes: cardiology.noteTemplates.map((n) => note(n.name, n.sections)),
    documents: cardiology.documentTemplates,
    medicines: cardiology.medicines,
    modules: ["billing", "reports", "laboratory"],
  },
  {
    // An ultrasound centre.
    ...NONE,
    key: "radiology",
    services: [
      US.abdomen, US.digestive, US.kidneys, US.prostate, US.uterus, US.preg1, US.preg2, US.thyroid, US.scrotum, US.stomach, US.surface, ECHO,
      s("XRAY", "IMAGING", 15, "Rentgen", "Рентген", "X-ray", { forms: ["Rentgen tavsifi"] }),
    ],
    forms: [
      ...centre(F.abdomenF, F.abdomenM, F.digestive, F.kidneys, F.uterus, F.preg1, F.preg2, F.thyroid, F.scrotum, F.stomach, F.surface, F.echo),
      {
        name: "Rentgen tavsifi",
        study: "OTHER",
        fields: "area | Tekshirilgan soha |  |  |  | Ko'krak qafasi; Umurtqa pog'onasi; Qo'l; Oyoq; Bosh suyagi; Burun yondosh bo'shliqlari\nprojection | Proyeksiya |  |  |  | To'g'ri; Yon; To'g'ri va yon\ndose | Nur dozasi | mZv\ndescription | Tavsif",
        body: "Tekshirilgan soha: {{area}}. Proyeksiya: {{projection}}.\nNur dozasi: {{dose}} mZv.\nTavsif: {{description}}",
      },
    ],
    notes: [],
    modules: ["billing", "reports"],
  },
  {
    ...NONE,
    key: "laboratory_medicine",
    services: [
      CBC,
      s("LAB-URINE", "LAB_TEST", 10, "Umumiy siydik tahlili", "Общий анализ мочи", "Urinalysis", { analytes: a("Solishtirma og'irligi|g/ml; pH|pH; Oqsil|g/l; Glyukoza|mmol/l; Leykotsitlar|k/m.da; Eritrotsitlar|k/m.da; Epiteliy|k/m.da") }),
      s("LAB-GLU", "LAB_TEST", 10, "Qondagi glyukoza", "Глюкоза крови", "Blood glucose", { analytes: a("Glyukoza|mmol/l") }),
      s("LAB-HBA1C", "LAB_TEST", 10, "Glikirlangan gemoglobin (HbA1c)", "Гликированный гемоглобин (HbA1c)", "HbA1c", { analytes: a("HbA1c|%") }),
      s("LAB-LIPID", "LAB_TEST", 10, "Lipid spektri", "Липидный спектр", "Lipid panel", { analytes: a("Umumiy xolesterin|mmol/l; Triglitseridlar|mmol/l; ZYuLP (HDL)|mmol/l; ZPLP (LDL)|mmol/l; Aterogenlik koeffitsiyenti|koef.") }),
      s("LAB-LIVER", "LAB_TEST", 10, "Jigar sinamalari", "Печёночные пробы", "Liver function tests", { analytes: a("ALT|U/l; AST|U/l; Umumiy bilirubin|mkmol/l; Bog'langan bilirubin|mkmol/l; Ishqoriy fosfataza|U/l; GGT|U/l; Umumiy oqsil|g/l; Albumin|g/l; Timol sinamasi|b") }),
      s("LAB-KIDNEY", "LAB_TEST", 10, "Buyrak sinamalari", "Почечные пробы", "Kidney function tests", { analytes: a("Kreatinin|mkmol/l; Mochevina|mmol/l; Siydik kislotasi|mkmol/l") }),
      s("LAB-COAG", "LAB_TEST", 10, "Koagulogramma", "Коагулограмма", "Coagulation panel", { analytes: a("Protrombin vaqti|s; PTI|%; INR|INR; AChTV|s; Fibrinogen|g/l; Trombin vaqti|s") }),
      s("LAB-CRP", "LAB_TEST", 10, "S-reaktiv oqsil va revmosinamalar", "С-реактивный белок и ревмопробы", "CRP and rheumatic tests", { analytes: a("S-reaktiv oqsil|mg/l; ASLO|XB/ml; Revmatoid omil|XB/ml") }),
      s("LAB-ELECTRO", "LAB_TEST", 10, "Elektrolitlar", "Электролиты", "Electrolytes", { analytes: a("Kaliy|mmol/l; Natriy|mmol/l; Xlor|mmol/l; Kalsiy|mmol/l; Magniy|mmol/l; Temir|mkmol/l") }),
      s("LAB-THYROID", "LAB_TEST", 10, "Qalqonsimon bez gormonlari", "Гормоны щитовидной железы", "Thyroid hormones", { analytes: a("TTG|mkXB/ml; Erkin T4|pmol/l; Erkin T3|pmol/l; Anti-TPO|XB/ml") }),
    ],
    notes: [],
    modules: ["laboratory", "billing", "reports", "inventory"],
  },
  {
    ...NONE,
    key: "obstetrics_gynecology",
    services: [
      s("GYN-CONSULT", "CONSULTATION", 25, "Ginekolog ko'rigi", "Приём гинеколога", "Gynaecologist visit"),
      s("OB-CONSULT", "CONSULTATION", 25, "Homilador ayol ko'rigi", "Приём беременной", "Antenatal visit"),
      US.uterus, US.preg1, US.preg2,
      s("GYN-SMEAR", "PROCEDURE", 10, "Surtma olish", "Взятие мазка", "Smear collection"),
      s("GYN-COLPO", "PROCEDURE", 20, "Kolposkopiya", "Кольпоскопия", "Colposcopy", { forms: ["Kolposkopiya"] }),
      s("GYN-CTG", "PROCEDURE", 30, "KTG (homila yurak urishi)", "КТГ плода", "Cardiotocography"),
    ],
    forms: [
      ...centre(F.uterus, F.preg1, F.preg2),
      {
        name: "Kolposkopiya",
        study: "OTHER",
        fields: "quality | Ko'rish sifati |  |  |  | Yetarli; Yetarli emas\nzone | Transformatsiya zonasi |  |  |  | 1-tur; 2-tur; 3-tur\nepithelium | Epiteliy\nacetic | Sirka kislotasi sinamasi\niodine | Shiller sinamasi\nvessels | Tomirlar\nbiopsy | Biopsiya |  |  |  | Olinmadi; Olindi",
        body: "Ko'rish sifati: {{quality}}. Transformatsiya zonasi: {{zone}}.\nEpiteliy: {{epithelium}}.\nSirka kislotasi sinamasi: {{acetic}}.\nShiller sinamasi: {{iodine}}.\nTomirlar: {{vessels}}.\nBiopsiya: {{biopsy}}.",
      },
    ],
    notes: [
      note("Ginekolog ko'rigi", { history: "Hayz: ___ yoshdan, ___ kundan, har ___ kunda. Oxirgi hayz: __.__.____.\nHomiladorlik ___, tug'ruq ___, abort ___, tushish ___.\nKontratsepsiya: ", examination: "A/B ___/___ mm.sim.ust. Tana harorati ___ °C.\nSut bezlari: \nQorin: \nKo'zguda: qin ___, bachadon bo'yni ___, ajralma ___.\nBimanual: bachadon ___, ortiqlari ___." }),
      note("Homilador ayol ko'rigi", { history: "Homiladorlik ___-chi, tug'ruq ___-chi. Oxirgi hayz: __.__.____. Taxminiy tug'ruq sanasi: __.__.____.", examination: "Muddat ___ hafta. Vazni ___ kg. A/B o'ng ___/___, chap ___/___ mm.sim.ust.\nQorin aylanasi ___ sm, bachadon tubi balandligi ___ sm.\nHomila holati ___, oldingi qismi ___, yurak urishi ___ marta/daqiqa.\nShish: " }),
    ],
    modules: ["billing", "reports", "laboratory"],
  },
  {
    ...NONE,
    key: "urology",
    services: [s("URO-CONSULT", "CONSULTATION", 20, "Urolog ko'rigi", "Приём уролога", "Urologist visit"), US.kidneys, US.prostate, US.scrotum, s("URO-MASSAGE", "PROCEDURE", 15, "Prostata massaji", "Массаж простаты", "Prostate massage"), s("URO-CATH", "PROCEDURE", 15, "Siydik pufagi kateterizatsiyasi", "Катетеризация мочевого пузыря", "Bladder catheterisation"), s("URO-UROFLOW", "PROCEDURE", 15, "Urofloumetriya", "Урофлоуметрия", "Uroflowmetry", { forms: ["Urofloumetriya"] })],
    forms: [...centre(F.kidneys, F.scrotum), { name: "Urofloumetriya", study: "OTHER", fields: "qmax | Eng yuqori oqim tezligi (Qmax) | ml/s\nqave | O'rtacha oqim tezligi (Qave) | ml/s\nvolume | Ajratilgan siydik hajmi | ml\ntime | Siyish vaqti | s\nresidual | Qoldiq siydik | ml", body: "Eng yuqori oqim tezligi (Qmax): {{qmax}} ml/s. O'rtacha (Qave): {{qave}} ml/s.\nAjratilgan siydik hajmi: {{volume}} ml, siyish vaqti: {{time}} s.\nQoldiq siydik: {{residual}} ml." }],
    notes: [note("Urolog ko'rigi", { complaints: "Siyish tez-tezligi: kunduzi ___, kechasi ___. Og'riq: ", examination: "Buyraklar paypaslanishi: \nPasternatskiy simptomi: o'ng ___, chap ___.\nSiydik pufagi: \nTashqi jinsiy a'zolar: \nRektal ko'rik (prostata): " })],
    modules: ["billing", "reports", "laboratory"],
  },
  {
    ...NONE,
    key: "endocrinology",
    services: [s("ENDO-CONSULT", "CONSULTATION", 25, "Endokrinolog ko'rigi", "Приём эндокринолога", "Endocrinologist visit"), US.thyroid, s("ENDO-GLU", "PROCEDURE", 5, "Glyukometr bilan qand o'lchash", "Измерение сахара глюкометром", "Glucometer test"), s("ENDO-FOOT", "PROCEDURE", 20, "Diabetik oyoq ko'rigi", "Осмотр диабетической стопы", "Diabetic foot check")],
    forms: centre(F.thyroid),
    notes: [note("Endokrinolog ko'rigi", { history: "Qandli diabet: ___ yildan, ___-tur. Insulin: ", examination: "Bo'yi ___ sm, vazni ___ kg, bel aylanasi ___ sm. A/B ___/___ mm.sim.ust., puls ___.\nQalqonsimon bez: \nTeri: \nOyoqlar (sezuvchanlik, puls): \nQand: och qoringa ___, ovqatdan keyin ___ mmol/l, HbA1c ___ %." })],
    modules: ["billing", "reports", "laboratory"],
  },
  {
    ...NONE,
    key: "gastroenterology",
    services: [s("GASTRO-CONSULT", "CONSULTATION", 20, "Gastroenterolog ko'rigi", "Приём гастроэнтеролога", "Gastroenterologist visit"), US.digestive, US.stomach, US.abdomen, s("GASTRO-EGDS", "PROCEDURE", 20, "EGDS (gastroskopiya)", "ЭГДС (гастроскопия)", "Gastroscopy", { forms: ["EGDS (gastroskopiya)"] })],
    forms: [
      ...centre(F.digestive, F.stomach, F.abdomenF, F.abdomenM),
      { name: "EGDS (gastroskopiya)", study: "OTHER", fields: "esophagus | Qizilo'ngach\ncardia | Kardiya |  |  |  | Yopiladi; To'liq yopilmaydi\nstomach | Oshqozon shilliq qavati\ncontents | Oshqozon ichidagi suyuqlik\npylorus | Pilorus |  |  |  | O'tkazadi; Deformatsiyalangan\nbulb | 12 barmoq ichak piyozchasi\nduodenum | 12 barmoq ichak postbulbar qismi\nhp | Helicobacter pylori testi |  |  |  | Manfiy; Musbat; O'tkazilmadi\nbiopsy | Biopsiya |  |  |  | Olinmadi; Olindi", body: "Qizilo'ngach: {{esophagus}}.\nKardiya: {{cardia}}.\nOshqozon shilliq qavati: {{stomach}}. Ichidagi suyuqlik: {{contents}}.\nPilorus: {{pylorus}}.\n12 barmoq ichak piyozchasi: {{bulb}}. Postbulbar qismi: {{duodenum}}.\nHelicobacter pylori testi: {{hp}}. Biopsiya: {{biopsy}}." },
    ],
    notes: [note("Gastroenterolog ko'rigi", { complaints: "Og'riq joyi: ___, ovqatga bog'liqligi: ___. Zarda ___, ko'ngil aynishi ___, ich kelishi ___.", examination: "Tili: \nQorin: \nJigar: qovurg'a yoyidan ___ sm. Taloq: \nOg'riqli nuqtalar: " })],
    modules: ["billing", "reports", "laboratory"],
  },
  {
    ...NONE,
    key: "therapy",
    services: [s("THER-CONSULT", "CONSULTATION", 20, "Terapevt ko'rigi", "Приём терапевта", "Therapist visit"), s("THER-REPEAT", "CONSULTATION", 15, "Terapevt takroriy ko'rigi", "Повторный приём терапевта", "Therapist follow-up"), ECG, s("INJ-IM", "PROCEDURE", 5, "Mushak orasiga ukol", "Внутримышечная инъекция", "Intramuscular injection"), s("INJ-IV", "PROCEDURE", 10, "Venaga ukol", "Внутривенная инъекция", "Intravenous injection"), s("INJ-DRIP", "PROCEDURE", 60, "Tomchi (sistema)", "Капельница", "Intravenous drip")],
    forms: centre(F.ecg),
    notes: [note("Terapevt ko'rigi", { examination: "Umumiy ahvoli: \nTana harorati ___ °C, A/B ___/___ mm.sim.ust., puls ___, nafas ___, SpO₂ ___ %.\nTeri va shilliq qavatlar: \nO'pka: \nYurak: \nQorin: \nShish: " })],
    modules: ["billing", "reports", "laboratory"],
  },
  {
    ...NONE,
    key: "pediatrics",
    services: [s("PED-CONSULT", "CONSULTATION", 20, "Pediatr ko'rigi", "Приём педиатра", "Paediatrician visit"), s("PED-NEWBORN", "CONSULTATION", 30, "Chaqaloq ko'rigi", "Осмотр новорождённого", "Newborn check"), s("PED-VACC", "PROCEDURE", 15, "Emlash", "Прививка", "Vaccination"), s("PED-INHAL", "PROCEDURE", 15, "Ingalyatsiya", "Ингаляция", "Inhalation")],
    notes: [
      note("Pediatr ko'rigi", { history: "Tug'ilgandagi vazni ___ g, bo'yi ___ sm. Ovqatlanishi: ko'krak / sun'iy / aralash.\nEmlashlar: \nAllergiya: ", examination: "Vazni ___ kg, bo'yi ___ sm, bosh aylanasi ___ sm. Harorati ___ °C, puls ___, nafas ___.\nTeri: \nTomoq: \nQuloq: \nO'pka: \nYurak: \nQorin: \nAxlati va siyishi: " }),
      note("Chaqaloq ko'rigi", { history: "Tug'ruq ___-chi, muddati ___ hafta. Apgar ___/___. Tug'ilgandagi vazni ___ g, bo'yi ___ sm.", examination: "Vazni ___ g, bo'yi ___ sm, bosh aylanasi ___ sm, ko'krak aylanasi ___ sm.\nLiqildoq ___ sm. Kindik: \nTeri (sarg'ayish): \nReflekslar: \nChanoq-son bo'g'imlari: \nEmishi: " }),
    ],
    modules: ["billing", "reports", "laboratory"],
  },
  {
    ...NONE,
    key: "neurology",
    services: [s("NEURO-CONSULT", "CONSULTATION", 30, "Nevrolog ko'rigi", "Приём невролога", "Neurologist visit"), s("NEURO-EEG", "PROCEDURE", 40, "EEG", "ЭЭГ", "EEG", { forms: ["EEG xulosasi"] }), s("NEURO-BLOCK", "PROCEDURE", 20, "Blokada", "Блокада", "Nerve block")],
    forms: [{ name: "EEG xulosasi", study: "OTHER", fields: "background | Asosiy ritm\nalpha | Alfa ritm chastotasi | Gs\namplitude | Amplitudasi | mkV\nsymmetry | Yarim sharlar simmetriyasi |  |  |  | Simmetrik; Asimmetrik\nphoto | Fotostimulyatsiya\nhyper | Giperventilyatsiya\nepi | Epileptiform faollik |  |  |  | Qayd etilmadi; Qayd etildi", body: "Asosiy ritm: {{background}}. Alfa ritm {{alpha}} Gs, amplitudasi {{amplitude}} mkV.\nSimmetriya: {{symmetry}}.\nFotostimulyatsiya: {{photo}}.\nGiperventilyatsiya: {{hyper}}.\nEpileptiform faollik: {{epi}}." }],
    notes: [note("Nevrolog ko'rigi", { complaints: "Bosh og'rig'i: joyi ___, xususiyati ___, haftasiga ___ marta. Bosh aylanishi: ", examination: "Hushi: \nKo'z qorachiqlari: \nYuz: \nTil: \nMushak kuchi: o'ng qo'l ___, chap qo'l ___, o'ng oyoq ___, chap oyoq ___ ball.\nPay reflekslari: \nPatologik belgilar: \nSezuvchanlik: \nMuvozanat (Romberg): \nMeningeal belgilar: " })],
    modules: ["billing", "reports"],
  },
  {
    ...NONE,
    key: "otorhinolaryngology",
    services: [s("ENT-EXAM", "CONSULTATION", 20, "LOR ko'rigi", "Приём ЛОР-врача", "ENT visit"), s("ENT-AUDIO", "PROCEDURE", 20, "Audiometriya", "Аудиометрия", "Audiometry", { forms: ["Audiometriya"] }), s("ENT-LAVAGE", "PROCEDURE", 15, "Quloqni yuvish", "Промывание уха", "Ear lavage"), s("ENT-SINUS", "PROCEDURE", 20, "Burun bo'shliqlarini yuvish", "Промывание пазух носа", "Sinus lavage"), s("ENT-ENDO", "PROCEDURE", 15, "LOR endoskopiyasi", "ЛОР-эндоскопия", "ENT endoscopy")],
    forms: [{ name: "Audiometriya", study: "OTHER", fields: [500, 1000, 2000, 4000].flatMap((hz) => [`r${hz} | O'ng quloq, ${hz} Gs | dB`, `l${hz} | Chap quloq, ${hz} Gs | dB`]).join("\n") + "\nbone | Suyak o'tkazuvchanligi", body: "O'ng quloq: 500 Gs {{r500}} dB, 1000 Gs {{r1000}} dB, 2000 Gs {{r2000}} dB, 4000 Gs {{r4000}} dB.\nChap quloq: 500 Gs {{l500}} dB, 1000 Gs {{l1000}} dB, 2000 Gs {{l2000}} dB, 4000 Gs {{l4000}} dB.\nSuyak o'tkazuvchanligi: {{bone}}." }],
    notes: [note("LOR ko'rigi", { examination: "Burun: nafas o'ng ___, chap ___; shilliq qavat ___; ajralma ___; to'siq ___.\nTomoq: bodomchalar ___, orqa devor ___.\nO'ng quloq: yo'li ___, parda ___. Chap quloq: yo'li ___, parda ___.\nPichirlab gapirish: o'ng ___ m, chap ___ m.\nHiqildoq: \nLimfa tugunlari: " })],
    modules: ["billing", "reports"],
  },
  {
    ...NONE,
    key: "ophthalmology",
    services: [s("EYE-EXAM", "CONSULTATION", 25, "Ko'z shifokori ko'rigi", "Приём офтальмолога", "Eye examination"), s("EYE-REFR", "PROCEDURE", 15, "Ko'rish o'tkirligi va refraksiya", "Острота зрения и рефракция", "Visual acuity and refraction", { forms: ["Ko'z tekshiruvi (refraksiya, bosim)"] }), s("EYE-IOP", "PROCEDURE", 10, "Ko'z ichi bosimi (tonometriya)", "Внутриглазное давление (тонометрия)", "Tonometry", { forms: ["Ko'z tekshiruvi (refraksiya, bosim)"] }), s("EYE-FUNDUS", "PROCEDURE", 15, "Ko'z tubini tekshirish", "Осмотр глазного дна", "Fundus examination"), s("EYE-GLASSES", "CONSULTATION", 20, "Ko'zoynak tanlash", "Подбор очков", "Glasses fitting", { forms: ["Ko'zoynak retsepti"] })],
    forms: [
      { name: "Ko'z tekshiruvi (refraksiya, bosim)", study: "OTHER", fields: ["od | O'ng ko'z (OD)", "os | Chap ko'z (OS)"].flatMap((e) => { const [k, l] = e.split(" | "); return [`${k}Vis | ${l}: ko'rish o'tkirligi`, `${k}Cor | ${l}: ko'zoynak bilan`, `${k}Sph | ${l}: sph | D`, `${k}Cyl | ${l}: cyl | D`, `${k}Ax | ${l}: ax | °`, `${k}Iop | ${l}: ko'z ichi bosimi | mm.sim.ust.`]; }).join("\n") + "\nfundus | Ko'z tubi", body: "OD: visus {{odVis}}, korreksiya bilan {{odCor}}; sph {{odSph}} D, cyl {{odCyl}} D, ax {{odAx}}°; ko'z ichi bosimi {{odIop}} mm.sim.ust.\nOS: visus {{osVis}}, korreksiya bilan {{osCor}}; sph {{osSph}} D, cyl {{osCyl}} D, ax {{osAx}}°; ko'z ichi bosimi {{osIop}} mm.sim.ust.\nKo'z tubi: {{fundus}}." },
      { name: "Ko'zoynak retsepti", study: "OTHER", fields: "odSph | OD: sph | D\nodCyl | OD: cyl | D\nodAx | OD: ax | °\nosSph | OS: sph | D\nosCyl | OS: cyl | D\nosAx | OS: ax | °\nadd | Add | D\npd | Qorachiqlar oralig'i (PD) | mm\npurpose | Maqsadi |  |  |  | Uzoq uchun; Yaqin uchun; Doimiy", body: "OD: sph {{odSph}} D, cyl {{odCyl}} D, ax {{odAx}}°.\nOS: sph {{osSph}} D, cyl {{osCyl}} D, ax {{osAx}}°.\nAdd: {{add}} D.\nQorachiqlar oralig'i (PD): {{pd}} mm.\nMaqsadi: {{purpose}}." },
    ],
    notes: [note("Ko'z shifokori ko'rigi", { examination: "Qovoqlar: \nKonyunktiva: \nShox parda: \nOld kamera: \nQorachiq: \nGavhar: \nShishasimon tana: \nKo'z tubi: " })],
    modules: ["billing", "reports"],
  },
  {
    ...NONE,
    key: "dermatology",
    services: [s("DERM-CONSULT", "CONSULTATION", 20, "Dermatolog ko'rigi", "Приём дерматолога", "Dermatologist visit"), s("DERM-SCOPY", "PROCEDURE", 15, "Dermatoskopiya", "Дерматоскопия", "Dermatoscopy"), s("DERM-CRYO", "PROCEDURE", 15, "Krioterapiya", "Криотерапия", "Cryotherapy"), s("DERM-REMOVE", "PROCEDURE", 20, "Hosila olib tashlash", "Удаление новообразования", "Lesion removal"), s("DERM-SCRAPE", "LAB_TEST", 10, "Zamburug'ga qirma", "Соскоб на грибы", "Fungal scraping")],
    notes: [note("Dermatolog ko'rigi", { examination: "Joylashuvi: \nToshma elementlari: \nRangi, chegarasi, o'lchami: \nQichishish: \nSoch va tirnoqlar: \nDermografizm: " })],
    modules: ["billing", "reports"],
  },
  {
    ...NONE,
    key: "surgery",
    services: [s("SURG-CONSULT", "CONSULTATION", 20, "Jarroh ko'rigi", "Приём хирурга", "Surgeon visit"), s("SURG-DRESS", "PROCEDURE", 15, "Bog'lam (yara tozalash)", "Перевязка", "Wound dressing"), s("SURG-STITCH", "PROCEDURE", 15, "Chok olish", "Снятие швов", "Suture removal"), s("SURG-ABSCESS", "PROCEDURE", 30, "Yiringni ochish", "Вскрытие абсцесса", "Abscess drainage"), s("SURG-MINOR", "PROCEDURE", 45, "Kichik jarrohlik amaliyoti", "Малая операция", "Minor surgery")],
    notes: [note("Jarroh ko'rigi", { examination: "Mahalliy holat (status localis): \nQorin: \nYara: o'lchami ___ sm, cheti ___, ajralma ___.\nLimfa tugunlari: " })],
    modules: ["billing", "reports", "inventory", "inpatient"],
  },
  {
    ...NONE,
    key: "orthopedics_traumatology",
    services: [s("ORTH-CONSULT", "CONSULTATION", 20, "Travmatolog-ortoped ko'rigi", "Приём травматолога-ортопеда", "Orthopaedic visit"), s("ORTH-CAST", "PROCEDURE", 30, "Gips qo'yish", "Наложение гипса", "Cast application"), s("ORTH-UNCAST", "PROCEDURE", 15, "Gipsni olish", "Снятие гипса", "Cast removal"), s("ORTH-INJ", "PROCEDURE", 15, "Bo'g'im ichiga ukol", "Внутрисуставная инъекция", "Intra-articular injection"), s("ORTH-DRESS", "PROCEDURE", 15, "Bog'lam (ortopediya)", "Перевязка (ортопедия)", "Orthopaedic dressing")],
    notes: [note("Travmatolog-ortoped ko'rigi", { history: "Jarohat vaqti: __.__.____, holati: ", examination: "Mahalliy holat: \nShish, ko'karish: \nHarakat hajmi: \nO'q bo'ylab og'riq: \nTomir va nerv holati (distal): \nRentgen: " })],
    modules: ["billing", "reports", "inventory"],
  },
  {
    ...NONE,
    key: "dentistry",
    services: [s("DENT-EXAM", "CONSULTATION", 20, "Stomatolog ko'rigi", "Осмотр стоматолога", "Dental check-up"), s("DENT-CLEAN", "PROCEDURE", 45, "Tishlarni professional tozalash", "Профессиональная чистка зубов", "Dental cleaning"), s("DENT-FILL", "PROCEDURE", 45, "Plomba", "Пломба", "Filling"), s("DENT-RCT", "PROCEDURE", 60, "Ildiz kanalini davolash", "Лечение корневых каналов", "Root canal treatment"), s("DENT-EXT", "PROCEDURE", 30, "Tish olish", "Удаление зуба", "Tooth extraction"), s("DENT-XRAY", "IMAGING", 10, "Tish rentgeni", "Рентген зуба", "Dental X-ray"), s("DENT-CROWN", "PROCEDURE", 60, "Koronka", "Коронка", "Crown"), s("DENT-ANEST", "PROCEDURE", 10, "Mahalliy og'riqsizlantirish", "Местная анестезия", "Local anaesthesia")],
    notes: [note("Stomatolog ko'rigi", { complaints: "Tish ___: sovuqqa ___, issiqqa ___, tishlaganda ___ og'riq.", examination: "Og'iz shilliq qavati: \nMilk: \nTish toshi: \nTishlov: \nTish ___: kavak ___, zondlash ___, perkussiya ___." })],
    modules: ["dental", "billing", "reports", "inventory"],
  },
  {
    ...NONE,
    key: "physiotherapy",
    services: [s("PT-CONSULT", "CONSULTATION", 20, "Fizioterapevt ko'rigi", "Приём физиотерапевта", "Physiotherapist visit"), s("PT-SESSION", "PROCEDURE", 45, "Fizioterapiya seansi", "Сеанс физиотерапии", "Physiotherapy session"), s("PT-MASSAGE", "PROCEDURE", 30, "Davolash massaji", "Лечебный массаж", "Therapeutic massage"), s("PT-ELECTRO", "PROCEDURE", 20, "Elektroforez", "Электрофорез", "Electrophoresis"), s("PT-MAGNET", "PROCEDURE", 20, "Magnitoterapiya", "Магнитотерапия", "Magnetotherapy"), s("PT-EXERCISE", "PROCEDURE", 40, "Davolash badantarbiyasi", "Лечебная физкультура", "Exercise therapy")],
    notes: [note("Fizioterapevt ko'rigi", { examination: "Og'riq (0–10): ___. Harakat hajmi: \nMushak tonusi: ", plan: "Muolaja: ___, kuniga ___ marta, jami ___ seans." })],
    modules: ["billing", "reports"],
  },
  {
    ...NONE,
    key: "pulmonology",
    services: [s("PULM-CONSULT", "CONSULTATION", 25, "Pulmonolog ko'rigi", "Приём пульмонолога", "Pulmonologist visit"), s("PULM-SPIRO", "PROCEDURE", 20, "Spirometriya", "Спирометрия", "Spirometry", { forms: ["Spirometriya"] }), s("PULM-NEB", "PROCEDURE", 15, "Nebulayzer bilan ingalyatsiya", "Ингаляция через небулайзер", "Nebuliser therapy")],
    forms: [{ name: "Spirometriya", study: "OTHER", fields: "fvc | FVC | l\nfvcp | FVC, me'yordan | %\nfev1 | FEV1 | l\nfev1p | FEV1, me'yordan | %\nratio | FEV1/FVC | %\npef | PEF | l/s\nafter | Bronxolitikdan keyin FEV1 | l\nchange | O'zgarish | %", body: "FVC: {{fvc}} l ({{fvcp}} %). FEV1: {{fev1}} l ({{fev1p}} %).\nFEV1/FVC: {{ratio}} %. PEF: {{pef}} l/s.\nBronxolitikdan keyin FEV1: {{after}} l, o'zgarish {{change}} %." }],
    notes: [note("Pulmonolog ko'rigi", { complaints: "Yo'tal: quruq / balg'amli, ___ kundan. Hansirash: ", history: "Chekish: ___ yil, kuniga ___ dona.", examination: "Nafas ___ marta/daqiqa, SpO₂ ___ %.\nKo'krak qafasi: \nPerkussiya: \nAuskultatsiya: " })],
    modules: ["billing", "reports", "laboratory"],
  },
  {
    ...NONE,
    key: "nephrology",
    services: [s("NEPH-CONSULT", "CONSULTATION", 25, "Nefrolog ko'rigi", "Приём нефролога", "Nephrologist visit"), US.kidneys],
    forms: centre(F.kidneys),
    notes: [note("Nefrolog ko'rigi", { examination: "A/B ___/___ mm.sim.ust. Shish: \nPasternatskiy simptomi: o'ng ___, chap ___.\nSutkalik siydik: ___ ml. Kreatinin ___ mkmol/l, KFT ___ ml/daq." })],
    modules: ["billing", "reports", "laboratory"],
  },
];

/** The set of a field; general practice works with the therapist's. */
export function kitFor(specialty: string | null | undefined): Kit | null {
  const key = specialty === "general_practice" ? "therapy" : specialty;
  return KITS.find((k) => k.key === key) ?? null;
}
