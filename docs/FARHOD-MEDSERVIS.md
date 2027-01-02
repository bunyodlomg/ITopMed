# Farhod MedServis — ishga tushirish (qisqa)

Manzil: **https://itopmed.itoppos.uz/login** (internet orqali). Hech narsa o'rnatilmaydi.

## 0. Klinika ochilgan (15.11.2026)
- Manzil: **https://itopmed.itoppos.uz/c/farhod-medservis**
- Egasi va shifokor: **Qoraboyev Farhod**. Kirish — login va parol; keyin Telegram ulanadi.
- Parol: Telegram orqali yuborilgan **bir martalik havola** bilan Farhod aka o'zi qo'yadi. Havola 72 soat amal qiladi va faqat bir marta ishlaydi.
- Havola eskirsa, serverda yangisini chiqaring: **Parolni unutdingizmi?** yoki SuperAdmin'dan so'rang.
- **Yangilanish:** dastur serverda turadi. Har bir yangi versiya hammaga o'zi yetib boradi, klinikada hech narsa qilish kerak emas.

Boshqa klinikani shu tarzda ochish (serverda):
```bash
/opt/itopmed/bin/itopmed-clinic farhod-medservis farhod.admin "Ism Familiya"
```

## 0.1. Shifokorning Word blankalari dasturda (22.11.2026)
Farhod aka yuborgan 16 ta Word fayl (`scripts/deploy/clinics/farhod-medservis.json`) — kirillchadan lotinchaga o'girilgan, me'yorlar faqat blankada yozilganicha:
- **Diagnostika shablonlari (12):** homiladorlik I va II–III trimestri, qorin bo'shlig'i umumiy (ayollar / erkaklar), hazm tizimi, oshqozon va 12 barmoqli ichak, buyraklar + siydik pufagi + prostata, bachadon va ortiqlari, qalqonsimon bez, yorg'oq, yuza a'zolar, transtorakal exokardiografiya.
- **Hujjatlar:** «Kardiolog ko'ruvi varag'i» (pastida shifokor telefoni, Telegram savollar uchun), «Ambulator davolanish haqida ma'lumotnoma».
- **Ko'rik shabloni:** «Kardiolog ko'ruvi: ko'rik va tavsiyalar» (ko'rik matni va sayr/ovqatlanish tavsiyalari).
- **Narxnoma:** 13 ta xizmat, shifokor narxlari bilan. Eski nomlar (UZI) yangisiga o'zgartiriladi — tarix saqlanadi; «Umumiy erkaklar UZI» arxivlanadi (narxnomada umumiy qorin UTT bitta).
- **Blank:** logotip (yurak belgisi) va shifokor telefoni — faqat bo'sh bo'lsa qo'yiladi.

Serverda qo'llash (yangi versiya o'rnatilgandan keyin; klinika o'zgartirgan narsalar ustidan yozilmaydi, qayta ishga tushirish xavfsiz):
```bash
sudo /opt/itopmed/bin/itopmed-clinic farhod-medservis --update
```
Keyin **Shablonlar** sahifasida eski «Kardiolog ko'ruvi» hujjati kerak bo'lmasa — arxivlang.

## 0.1.1. Shifokor, qabulxona va kassa uchun soddalashtirish (30.11.2026)
Klinikadagi fikr: dastur chalkash, admin va shifokor ishi aralashgan, davolash bo'limida vaqt ketadi. Qilingan ishlar:
- **Ikki rejim (Farhod aka uchun):** yuqoridagi **Shifokor | Admin** tugmasi.
  - *Shifokor* — faqat **Bugungi bemorlarim**, **Bemorlar**, **Mening jadvalim**. Kirganda to'g'ri bugungi bemorlarga ochiladi.
  - *Admin* — klinikani boshqarish: bosh sahifa (moliya), qabulxona, kassa, hisobotlar, xodimlar, narxlar, shablonlar, sozlamalar. Shifokorning shaxsiy ish sahifalari bu yerda ko'rinmaydi.
  - Rejim faqat ko'rinishni o'zgartiradi; ruxsatlar serverda avvalgidek tekshiriladi.
- **Qabulxona** (registrator) faqat: Qabulxona, Navbat, Bemorlar, Qabulga yozish — kirganda qabulxona ochiladi. Pul summalari (bugun to'landi, qarzdorlik) faqat pul oladiganlarga ko'rinadi; registratorga faqat «To'langan / To'lanmagan».
- **Yangi bemor:** familiya, ism, tug'ilgan yil, jinsi (ikki katta tugma: Ayol / Erkak — UTT blankasini tanlaydi), telefon va manzil (ixtiyoriy). Otasining ismi, kim yubordi, imtiyoz — «Qo'shimcha» ichida. «Bu yangi bemor» belgisi faqat o'xshash bemor topilganda chiqadi.
- **Kassa:** sahifa ochilganda bugun to'lashi kerak bo'lgan birinchi bemor darhol ochiq turadi.
- **Ko'rik varag'i** (qabul sahifasi) — Word'dagi kabi bitta varaq: Shikoyati, Ko'rik (blanka matni bilan tayyor), Tashxis / Hamroh / Asorati (erkin matn, har biri yangi qatorda; ko'p qo'yiladigan tashxislar bir bosishda), Tavsiya, keyingi kelish. Ikki tugma: **Saqlash** (Ctrl+S) va **Yakunlash** (Ctrl+Enter). Yozilgan matn brauzerda ham saqlanib turadi — sahifa yopilsa yo'qolmaydi. «Oldingi ko'rikdan» faqat bo'sh joylarni to'ldiradi. Retsept quruvchi, laboratoriya, kalkulyatorlar, tish kartasi, dispanser — **Kengaytirilgan** ko'rinishda (bir bosish).
- **UTT / EXO blankasi** — qog'ozdagidek: shifokorning asl matni, me'yoriy so'zlar oldindan yozilgan, bo'sh joy matn ichida. Bo'sh joyni bosib yoziladi, **Enter/Tab** — keyingi bo'sh joy; me'yordan tashqari son darhol qizil. «Butun matnni erkin tahrirlash» — har qanday so'zni o'zgartirish, chop etilganda aynan shunday chiqadi. Xulosa birinchi qatorda, tavsiya pastida.
- **Blankalar asl kirill yozuvida:** D diskdagi 16 ta Word fayldan 12 ta tekshiruv blankasi, «Кардиолог кўруви» va «Маълумотнома» hujjatlari, «Кардиолог кўруви» ko'rik shabloni — shifokor yozganidek (22.11 dagi lotin nusxalar o'rnida). Kirill blankaning chop etilgan varag'ida yorliqlar ham kirillda (Бемор, Сана, Хулоса).
- **Serverda:** `itopmed-clinic farhod-medservis --update` yangi blankalarni qo'shadi va 22.11 dagi lotin blankalarni arxivlaydi — **faqat klinika ularni o'zgartirmagan bo'lsa** (aks holda tegmaydi; Shablonlar sahifasida qo'lda arxivlash mumkin). Eski natijalar o'z blankasi bilan saqlanib qoladi.

## 0.1.2. Ishga tushirish oldidan brauzerda to'liq sinov va tuzatishlar (01.12.2026)
Lokal nusxada (sintetik bemorlar) qabulxona → shifokor → UTT blankasi → kassa oqimi 4 tilda (lotin, kirill, rus, ingliz) bosib chiqildi.
- **Tillar:** «Tekshiruvlar» (UTT/EXO) sahifasi, menyudagi «Tekshiruvlar», Sozlamalardagi «Hujjatlarni Telegram orqali yuborish» va qabulxonaning «Telegram orqali yuborish» kartasi tarjimasiz edi (ekranda `studies.title` kabi kalit chiqardi) — 4 tilga tarjima qilindi. `npm run i18n:check` endi koddagi har bir kalitni ham tekshiradi, bunday xato qaytib kelmaydi.
- **Summalar** har bir ekranda bir xil: rus tilida hamma joyda «сум» (avval bir joyda «UZS»). Kassada «To'landi: 120 000 so'm» (valyuta bilan).
- **Ko'rik varag'i:** qabulxona o'lchagan bosim blankadagi «А/Б __/__» o'rniga o'zi yoziladi. «Bemorga qog'oz» ro'yxatida klinikaning o'z hujjatlari birinchi, takror «Qabul xulosasi» chiqmaydi.
- **Takror shablonlar:** boshlang'ich to'plamdagi lotin «Kardiolog ko'ruvi», «Ma'lumotnoma» hujjatlari va «Kardiolog konsultatsiyasi» ko'rik shabloni Farhod akaning kirill nusxalari bilan takrorlanardi. `--update` ularni arxivlaydi — **faqat o'zgartirilmagan bo'lsa** (arxivdan qaytarish mumkin).
- **Qabulxona, xizmatlar:** ayol bemorga prostata / yorg'oq UTT, erkakka bachadon / homiladorlik UTT ro'yxat oxirida, «Faqat erkaklar uchun / Faqat ayollar uchun» belgisi bilan (xato belgilansa qizil). EhoKG EKGsiz belgilansa — narxnomadagi «EKG bo'lishi shart» eslatmasi. Hech narsa taqiqlanmaydi, faqat eslatma.
- **Qalqonsimon bez UTT:** ikkala bo'lak o'lchamlari yozilganda «Суммар ҳажми» o'zi hisoblanadi (0,479 × U×Q×E o'ng + chap, sm³); shifokor o'z sonini yozsa — o'shanisi qoladi.

## 0.1.3. Dorilar, retsept qog'ozi va klinika nomi hamma joyda (01.12.2026)
- **Dori yozish ko'rik varag'ining o'zida** (5-bo'lim «Dorilar (retsept)»): dorini qidirish → doza tugmasi tabletka rasmi bilan (¼, ½, ¾, 1, 1½, 2 yoki «5 ml») → **Ertalab / Tushlik / Kechqurun / Uxlashdan oldin** (soat va «kuniga N mahal» o'zi yoziladi) → ovqatdan oldin / bilan / keyin → 3, 5, 7, 10, 14, 30 kun. Pastida «Retseptda shunday chiqadi» satri va **jami kurs uchun nechta tabletka** (½ × 2 mahal × 14 kun = 14 tabletka).
- **Retsept qog'ozi:** blank (logotip, FARHOD MEDSERVIS), bemor ramkada, har dori uchun kun jadvali — qaysi vaqtda qancha (tabletka rasmi) va soat qizil ramkada; kurs, ovqatga nisbatan, jami; imzo, muhr joyi. Bemorlar «kuniga 2 marta»dan ko'ra «ertalab 1 ta, kechqurun 1 ta»ni to'g'ri tushunadi (Universal Medication Schedule tadqiqotlari).
- **«Кардиолог кўруви» va boshqa hujjatlarda** dori satri: «Amlodipin 5 mg — 1/2 tabletka — ertalab 08:00, kechqurun 20:00 · ovqatdan keyin · 14 kun · jami 14 tabletka». Telegram'ga yuboriladigan PDF/Word ham shunday.
- **Klinika nomi va logotipi:** har bir qog'oz tepasida katta «FARHOD MEDSERVIS», ostida «"DOCTORLAR NFF" XK», litsenziya, manzil, telefon; pastida nom va telefon. Dastur sarlavhasida va brauzer yorlig'ida ham klinika logotipi va nomi.
- **Qog'oz qorong'i rejimda ham oq** (ekranda ham, chop etilganda ham — avval qorong'i rejimda chop etilsa matn xira chiqardi).

## 0.2. Ishga tushirish kuni: sinov bemorlarini tozalash
Sinab ko'rishda kiritilgan bemorlar haqiqiy ish boshlanishidan oldin o'chiriladi:
1. Farhod aka (klinika egasi) **Sozlamalar** → **«Sinov bemorlarini tozalash»** kartasini ochadi.
2. Maydonga klinika manzilini yozadi: `farhod-medservis` → **Barcha bemorlarni o'chirish**.
3. O'chadi: barcha bemorlar, navbat, qabullar, ko'rik yozuvlari, tashxislar, retseptlar, tekshiruv natijalari, hisoblar, to'lovlar, kassa smenalari. Navbat raqamlari yana 1 dan boshlanadi.
4. Qoladi: xodimlar, xizmatlar va narxlar, shablonlar, jadval, sozlamalar, blank, audit jurnali (faqat sonlar yoziladi).

Faqat klinika egasi bajara oladi (dastur va ma'lumotlar bazasi ikkalasi tekshiradi). **Qaytarib bo'lmaydi** — haqiqiy bemorlar kiritilgandan keyin ishlatilmaydi.

## 1. Klinikada — Farhod akaning kompyuterida (10 daqiqa)
1. Chrome yoki Edge'da **itopmed.itoppos.uz/login** ni oching → login va parol bilan kiring.
2. Telefoniga **Google Authenticator** o'rnating → ekrandagi QR kodni skanerlang → 6 xonali kodni kiriting.
3. **Tiklash kodlarini yarating** → qog'ozga yozib, seyfga qo'ying.
4. **Sozlamalar** bo'limida:
   - klinika manzili va telefonini yozing;
   - **"Hujjat blanki"** → logotip va litsenziya qatori.
5. **Shifokorlar va jadval** → ish kunlari va soatlarini tekshiring. Farhod aka: Du–Ju, 8:00–18:00. Shanba ishlasa, qo'shing.
6. **Shablonlar** → **"Kardiolog ko'ruvi"** → kerak bo'lsa pastiga qo'shimcha qator yozing. Masalan: `Tel: +998 .. ... .. .. (Telegram savollar uchun)`.
7. Brauzer menyusidan **"Ilovani o'rnatish"** ni tanlang — ish stolida ITop Med belgisi paydo bo'ladi.

## 2. Uch ish o'rni: Farhod aka, Qabulxona, Kassa (27.11.2026)
> **24.12.2026: Admin alohida.** SuperAdmin klinika sahifasidagi "Adminni shifokordan ajratish" kartasida adminga alohida login va parol beradi. Shundan keyin Farhod akaning o'z loginida faqat shifokor ishi qoladi; quyida "Farhod aka" deb yozilgan sozlash ishlari (xodimlar, rollar, narxlar, shablonlar) admin logini bilan qilinadi. Parol repoga yozilmaydi. Qabulxona va Kassaga tegilmaydi; ularning ishlayotgani adminda **Klinikani qurish** sahifasida ko'rinadi.

- **Farhod aka** — klinika egasi va shifokor (rollar: egasi, shifokor, bosh shifokor, registrator). **Pul qabul qilmaydi**: qabul paytida qo'shgan xizmati (EhoKG, EKG…) to'lanmagan holda Kassaga tushadi.
- **Qabulxona** (rol: Registrator) — bemorni yozadi, xizmatlarni belgilaydi, bosim/vazn/bo'y/pulsni yozadi, talon beradi. Registrator roliga qo'shilgan: «Xizmatlarni hisobga qo'shish» (`billing.charge`) va «Hayotiy ko'rsatkichlarni kiritish» (`vitals.write`). Pul olmaydi, tibbiy yozuvlarni ko'rmaydi.
- **Kassa** (rol: Kassir) — **Kassa: to'lov** sahifasida bemorning hamma to'lanmagan xizmatlari: to'liq / aralash / bir qismi, chek; kun boshida smenani ochadi, oxirida yopadi.
- Yangi xodim: **Xodimlar → Xodim qo'shish** → ism, rol, login, parol.
- **Bepul qayta ko'rik (10 kun):** ko'rik uchun to'lagan bemor 10 kun ichida qayta kelsa, ko'rik bepul; keyin bir marta to'laydi va yana 10 kun bepul. Qabulxonada bemor tanlanganda tepada yashil («Ko'rik BEPUL — yana N kun») yoki sariq («Bepul muddat tugagan») yozuv chiqadi, navbatda «Bepul qayta ko'rik». Kun soni: **Xizmatlar → Chegirmalar** (faqat klinika egasi). Tekshiruvlar (EKG, EhoKG, UTT) boshida har doim pullik; shu sahifadagi ro'yxatda har bir xizmatga o'z kuni yoziladi (0 — har doim pullik, bo'sh — umumiy qoida).
- **To'lay olmagan bemorga yengillik:** Kassada, bemor kartasida yoki shifokor varag'ida «Bemor to'lay olmaydimi?» — xizmatlar tanlanadi, bepul yoki bemor to'laydigan summa yoziladi, sababi tanlanadi; qolganidan voz kechiladi va qarz qolmaydi. Eski hisob «Yengillik bilan qayta chiqarildi» deb bekor bo'ladi, o'rniga arzon hisob chiqadi, to'langan pul yangisiga o'tadi. Ruxsat: «Bepul qayta ko'rik va to'lay olmaganlarga yengillik» (egasi, administrator, kassir; boshqa lavozimga egasi **Lavozimlar** sahifasida beradi — shifokor faqat bugungi o'z bemoriga bera oladi). Kim qancha bergani **Nazorat** sahifasida.
- **Shablonlar:** shifokor davolash va yozuv shablonlarini o'zi yozadi, o'zinikini o'zgartiradi, klinikanikidan nusxa oladi; yangi shablon atigi ikki joy — **Tashxis** va **Davolash**: nomi tashxisdan olinadi, dori va tavsiyalar qog'ozdagidek qatorma-qator yoziladi yoki Worddan qo'yiladi, ko'p yozadigan dorilari bir bosishda tushadi, dastur har bir qatorni qanday tushunganini ko'rsatadi; saqlangan shablon ham xuddi shu matn bo'lib ochiladi. Qabul varag'ida ham «Davolash shablonlari» ostida **Yangi shablon yaratish** tugmasi bor («Bugungi bemorlarim» sahifasida ham): alohida oynada ochiladi, qaytganda yangi shablon ro'yxatda turadi.
- **Login va parol** (29.11.2026): **Xodimlar** → xodimni oching → **Login va parol** kartasida loginni ham, parolni ham Farhod aka o'zi o'zgartiradi. Xodimning ochiq seanslari yopiladi.
- **O'z login va parolim:** Farhod aka **Xodimlar** ro'yxatidan o'zini ochadi → **Mening login va parolim** → hozirgi parolni yozib saqlaydi.
- **Bo'limlar:** **Rollar** sahifasida kassa va qabulxona rolini ochib, qaysi bo'limlar ko'rinishini belgilaydi. Yangi rol yaratish yoki keraksiz rolni o'chirish ham shu yerda.
- **Bitta bemorni o'chirish:** bemor sahifasining pastida **Bemorni o'chirish** bo'limi bor, uni faqat klinika egasi ko'radi. Bemor uning qabullari, yozuvlari, hisoblari va to'lovlari bilan birga o'chadi. Qaytarib bo'lmaydi.
- Qabulxona yozgan bemor shifokorning **Bugungi bemorlarim** ro'yxatida va **Kassa**da ~8 soniyada paydo bo'ladi. Oynaga qaytilganda esa darhol paydo bo'ladi.

Serverda (egasining paroli kerak emas, har bir amal ilovadagi tekshiruvlar va audit bilan):
```bash
sudo /opt/itopmed/bin/itopmed-clinic farhod-medservis --admin /root/ops.json   # scripts/lib/clinic-admin.ts
```
`ops.json` — amallar ro'yxati: `role-permissions`, `owner-roles`, `remove-member`, `add-staff` (birinchi parol bir marta ekranga chiqadi), `purge-patients`, `set-login`.

**Login va parolni klinika tanlaganiga o'zgartirish** (`set-login`): xodim `login` yoki `role` bo'yicha topiladi. Rol bo'yicha qidirishda ega hisobga olinmaydi, faqat `"clinic_owner"` bo'lsa ega topiladi. Parol faqat `ops.json` ichida turadi: bazaga xeshlangan holda yoziladi, ekranga chiqmaydi, eski sessiyalar yopiladi.
```json
[
  { "op": "set-login", "role": "clinic_owner", "newLogin": "yangi.login", "password": "…" },
  { "op": "set-login", "role": "receptionist", "newLogin": "…", "password": "…" },
  { "op": "set-login", "role": "cashier", "newLogin": "…", "password": "…" }
]
```
Parollar repoga yozilmaydi. `ops.json` faylini serverda yarating, buyruqni ishga tushiring, keyin faylni o'chiring: `shred -u /root/ops.json`.

To'liq qo'llanma rasmlar bilan: `docs/pdf/ITopMed-Farhod-MedServis-qollanma.pdf` (rasmlar: `scripts/docs/farhod-screenshots.ts`).

## 3. Printerlar
- **A4 printer** (ko'rik varag'i va retsept uchun) va **chek printeri** (80 yoki 58 mm) Windows'ga odatdagidek ulanadi.
- Chop etish oynasida kerakli printerni tanlaysiz:
  - talon va chek → chek printeri;
  - "Kardiolog ko'ruvi" varag'i → A4 printer.
- Chek **fiskal emas** (soliq kassasi emas).

## 4. Birinchi bemor bilan sinab ko'ring
1. **Registrator — Qabulxona** sahifasida:
   - familiya, ism, tug'ilgan yili (masalan 1958) va manzilni yozing;
   - xizmatlarni belgilang;
   - to'lovni tanlang: **to'liq / qisman / qarzga**;
   - bosim, vazn, bo'y, pulsni yozing;
   - **Navbatga qo'shish** → navbat raqami chiqadi → **talon** va **chek**ni chop eting.
2. **Shifokor — Bugungi bemorlarim** sahifasida:
   - bemor kirmasdan oldin uning yoshi, bosimi, to'lovi va qarzi ko'rinadi;
   - **Qabulni boshlash** → shablon → yozing → **Imzolash**;
   - tashxis va retseptni qo'shing;
   - kerak bo'lsa **EXO / EKG**'ni qo'shing (to'lab yoki qarzga);
   - **"Kardiolog ko'ruvi"** varag'ini chop etib, bemorga bering. Unda narx yo'q.
3. **Qarz:** Kassa → **Kassa: to'lov** → bemorni topib → to'lov (qolgan qarz shu ro'yxatda turadi).
4. **Excel:**
   - bemor kartasida → **Excel** tugmasi;
   - **Sozlamalar** → «Barcha bemorlarni Excel'da yuklab olish (ZIP)».

## Muammo bo'lsa
- **Kira olmayapti:**
  - login yoki parolni tekshiring;
  - xodim parolini unutsa: **Xodimlar** → xodimni oching → **"Yangi parol berish"**.
- **Farhod aka telefonini yo'qotsa:** tiklash kodlaridan biri bilan kiradi.
- **Internet uzilsa:** sayt ishlamaydi. Internet qaytgach, hammasi joyida bo'ladi — ma'lumot serverda saqlanadi. Har kuni 03:30 da zaxira nusxa olinadi.
