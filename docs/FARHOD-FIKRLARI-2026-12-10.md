# Shifokor bilan suhbat (video, 2026-12-10): talablar va holati

Video suhbatdan ajratib olingan talablar. Bemor ma'lumoti yo'q.

| # | Talab | Holati | Qayerda |
|---|---|---|---|
| 1 | Tashxisning 2 harfini yozsa, ro'yxati chiqsin (asosiy, hamroh, asorat) | Tayyor | Ko'rik varag'i: shifokorning o'z oldingi yozuvlaridan; lotin va kirillda qidiradi |
| 2 | Tavsiyalar ham shunday chiqsin | Tayyor | Tavsiya maydoni |
| 3 | Dorilar bazasi: qidirish, vaqt va kunni o'zgartirish | Tayyor | O'ng panel → Dorilar; yozilgan dorida «O'zgartirish» |
| 4 | Fizioterapiya ro'yxati | Tayyor | O'ng panel → Dorilar → Fizioterapiya |
| 5 | Keyingi kelishda nima qilinishi; qabulxonada tayyor chiqsin | Tayyor | Varaqda «Keyingi safar nima qilinadi»; qabulxonada xizmatlar belgilangan holda chiqadi |
| 6 | Tanlangan tahlillar ajralib tursin, varaqda ham chiqsin | Tayyor | Tahlillar paneli; ko'rik qog'ozi, retsept |
| 7 | Tekshiruv blankasida izoh (tosh o'lchami) va o'z so'zlari eslab qolinsin | Tayyor | Har a'zo yonidagi izoh belgisi; variantlar ro'yxatida oldin yozilganlari |
| 8 | Xulosa va tavsiyalar ham eslab qolinsin | Tayyor | Tekshiruv blankasi → Xulosa |
| 9 | Faqat tekshirilgan a'zo chop etilsin | Tayyor | Tegilmagan a'zo avtomatik tushib qoladi; ko'z belgisi bilan boshqariladi |
| 10 | Qog'oz bir betga sig'sin | Tayyor | Juda uzun qog'oz baribir 2 betga o'tadi: matn o'qib bo'lmas darajada kichraytirilmaydi |
| 11 | Yo'qolgan qog'ozni qabulxona qayta chop etsin | Tayyor | Bemor kartasi → Qabullar → «Qog'ozlar» (o'sha kunning hisobi yopilgan bo'lsa) |
| 12 | Tahlil rasmi va PDF kartada tursin | Tayyor | Tahlillar paneli, bemor kartasi |
| 13 | Oldingi ko'rikni dorilari bilan ko'chirish | Tayyor | «O'tgan qog'ozni olish» |
| 14 | Bemor rasmni Telegramdan yuborsin | Tayyor | Klinika boti; bir chatda bir necha bemor bo'lsa, kimniki ekanini so'raydi |
| 14a | Bot navbat va kelish vaqtini aytsin | Tayyor | Botda «Qabullarim va navbatim»: vaqt, navbat raqami, oldinda necha kishi. Eslatmada «Kelaman» / «Kela olmayman»; «Kelaman» javobi qabulxona ro'yxatida ko'rinadi |
| 15 | Qabulxona shikoyatni oldindan yozib qo'ysin | Qilinmadi | Suhbatda keyingi bosqich g'oyasi sifatida aytilgan |
| 16 | To'lovsiz navbatga qo'yish | Oldin ham bor edi | Qabulxona → «Qarzga» yoki bepul qayta ko'rik |
| 17 | Bugungi ish tugamasa, yakunlashda ogohlantirsin | Tayyor | «Yakunlash» tugmasi |

## Bilib qo'yish kerak

- **Reja shu kunning o'zida taklif qilinmaydi.** Bugun yozilgan reja ertadan boshlab chiqadi va kelish kunidan keyin 180 kun kutadi.
- **«Kerak emas»** xizmatni to'lanmagan hisobdan ham oladi. Puli to'langan bo'lsa, faqat kassir qaytaradi.
- **A'zolar bo'yicha chop etish** faqat bir necha a'zoli blankalarda ishlaydi. Homiladorlik, EXO va boshqa bir mavzuli blankalar to'liq chiqadi (`src/lib/report-organs.ts`).
- **Fayllar** tibbiy ma'lumot hisoblanadi: davolovchi shifokor hammasini, qabulxona faqat o'zi qo'shganini ko'radi. Har ochish jurnalga yoziladi.
- **Telegram** orqali kelgan rasm uchun klinika boti ulangan va bemor chati kartasiga bog'langan bo'lishi kerak.
