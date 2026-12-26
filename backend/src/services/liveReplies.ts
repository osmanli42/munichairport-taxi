// Fertige Antworten für den Live-Chat (Deutsch, Englisch, Türkisch). Die Texte stehen hier als Vorgabe; was der Admin ändert, ausblendet
// oder neu anlegt, liegt in `live_replies` und gewinnt. Zeile löschen = wieder die Vorgabe. Fakten: FAQ, AGB und Treffpunkt-Seite.
// Platzhalter {name} {route} {price} {date} {time} {pax} {code} {discount}; ein Teil in [ … ] entfällt, wenn ein Platzhalter darin leer ist.
import { query, run } from '../db';

export type Lang = 'de' | 'en' | 'tr';
export const LANGS: Lang[] = ['de', 'en', 'tr'];
export const REPLY_CATS = ['greet', 'price', 'luggage', 'airport', 'book', 'change', 'extra', 'promo', 'close'] as const;
export type ReplyCat = (typeof REPLY_CATS)[number];
/** Wo der Besucher gerade steht: für die Vorschläge ohne Frage (frontend: live/chat/replies.ts) */
export type ReplyStep = 'browse' | 'prices' | 'form' | 'review' | 'error' | 'booked';
export type Reply = { key: string; cat: ReplyCat; title: string; keywords: string[]; steps: ReplyStep[]; promo: boolean; de: string; en: string; tr: string; custom: boolean; edited: boolean; hidden: boolean; used: number };

const WA = '+49 151 41620000';
type Def = [key: string, cat: ReplyCat, title: string, keywords: string, steps: string, de: string, en: string, tr: string];

// Schlüssel der alten Vorlagen bleiben gleich, damit die Zählung weiterläuft. Stichwörter wie nach plain() geschrieben, durch | getrennt.
const DEFS: Def[] = [
  // ---- Begrüßung, passend zum Schritt ----
  ['price', 'greet', 'Selam ve fiyatı', '', 'prices',
    'Hallo 👋 Ich bin {name} von Munich Airport Taxi. [Ihre Fahrt {route} kostet {price} Festpreis, inklusive Gepäck und Maut. ]Haben Sie Fragen dazu?',
    "Hi 👋 I'm {name} from Munich Airport Taxi. [Your ride {route} is a fixed price of {price}, luggage and tolls included. ]Any questions?",
    'Merhaba 👋 Ben Munich Airport Taxi’den {name}. [{route} yolculuğunuz sabit {price}, bagaj ve otoyol dahil. ]Sormak istediğiniz bir şey var mı?'],
  ['question', 'greet', 'Yardım edebilir miyim?', 'hallo|hello|hi there|guten tag|guten morgen|guten abend|good morning|good evening|servus|gruss gott|merhaba|selam|iyi gunler|iyi aksamlar', 'browse|prices|form',
    'Hallo! Hier ist {name} von Munich Airport Taxi. Wie kann ich Ihnen helfen?',
    'Hello! This is {name} from Munich Airport Taxi. How can I help you?',
    'Merhaba! Ben Munich Airport Taxi’den {name}. Size nasıl yardımcı olabilirim?'],
  ['ask_route', 'greet', 'Nereden nereye, fiyat söyleyeyim', 'was kostet|wie teuer|wieviel|wie viel|preis fur|how much|price for|cost to|quote|fiyat ne|ne kadar|kac euro|ucret', 'browse',
    'Hallo 👋 Schreiben Sie mir kurz Start, Ziel und Uhrzeit, dann nenne ich Ihnen gleich den Festpreis.',
    'Hi 👋 Just tell me your pickup, destination and time and I’ll give you the fixed price right away.',
    'Merhaba 👋 Nereden nereye ve saat kaçta gideceğinizi yazın, sabit fiyatı hemen söyleyeyim.'],
  ['form', 'greet', 'Formda yardım', 'formular|ausfullen|feld|the form|form|formu|doldur', 'form',
    'Hallo! Kann ich Ihnen beim Buchungsformular helfen? Auf Wunsch nehme ich die Buchung auch gern für Sie auf.',
    'Hi! Can I help you with the booking form? If you like, I can also take the booking for you.',
    'Merhaba! Rezervasyon formunda yardımcı olabilir miyim? İsterseniz rezervasyonu sizin için ben de alabilirim.'],
  ['form_error', 'greet', 'Form hata verdi', 'fehler|geht nicht|funktioniert nicht|klappt nicht|error|not work|doesn t work|can t book|hata|olmuyor|calismiyor|kabul etmiyor', 'error',
    'Hallo! Macht ein Feld im Formular Probleme? Schreiben Sie mir kurz, welches, dann lösen wir das. Oder ich nehme die Buchung direkt für Sie auf.',
    'Hi! Is one of the form fields causing trouble? Tell me which one and we’ll sort it out. Or I can take the booking for you.',
    'Merhaba! Formda bir alan sorun mu çıkarıyor? Hangisi olduğunu yazın, birlikte çözelim. İsterseniz rezervasyonu sizin için ben alayım.'],
  ['almost_done', 'greet', 'Son adımda', '', 'review',
    'Fast geschafft 👍 Wenn alle Angaben stimmen, fehlt nur noch der Klick auf „Verbindlich buchen“. Haben Sie noch eine Frage?',
    'Almost there 👍 If all details are correct, just click "Confirm booking". Do you have any other question?',
    'Neredeyse tamam 👍 Bilgiler doğruysa geriye yalnızca rezervasyonu onaylamak kalıyor. Başka bir sorunuz var mı?'],

  // ---- Preis und Zahlung ----
  ['fixed', 'price', 'Fiyat sabit mi?', 'festpreis|preis fest|fest preis|fix|taxameter|zuschlag|versteckt|aufpreis|stau|fixed price|final price|hidden|extra cost|surcharge|the meter|traffic|sabit|ek ucret|gizli|trafik|taksimetre', 'prices|review',
    'Ja, das ist ein Festpreis[: {price}]. Kein Taxameter, kein Zuschlag bei Stau oder in der Nacht. Gepäck und Maut sind inklusive.',
    'Yes, this is a fixed price[: {price}]. No meter, no extra charge for traffic or at night. Luggage and tolls are included.',
    'Evet, fiyat sabittir[: {price}]. Taksimetre yok, trafikte veya gece ek ücret yok. Bagaj ve otoyol dahildir.'],
  ['per_car', 'price', 'Kişi başı mı, araç mı?', 'pro person|pro fahrzeug|pro kopf|fur alle|per person|per car|per vehicle|for all of us|kisi basi|arac basi|hepimiz', 'prices',
    'Der Preis gilt für das ganze Fahrzeug, nicht pro Person[: {price} für {pax}].',
    'The price is for the whole vehicle, not per person[: {price} for {pax}].',
    'Fiyat kişi başı değil, araç içindir[: {pax} için {price}].'],
  ['payment', 'price', 'Nasıl ödenir?', 'bezahl|zahlen|zahlung|barzahl|bar|karte|kreditkarte|vorauszahl|anzahl|paypal|ec karte|pay|paying|payment|cash|credit card|card|deposit|prepay|odeme|oderim|odeyebilir|nakit|kart|on odeme|kapora', 'form|review',
    'Sie zahlen bequem bar beim Fahrer oder per Kreditkarte. Das wählen Sie bei der Buchung, eine Vorauszahlung ist nicht nötig.',
    'You can pay the driver in cash or by credit card. You choose when booking, no prepayment needed.',
    'Şoföre nakit ya da kredi kartıyla ödeyebilirsiniz. Bunu rezervasyonda seçersiniz, ön ödeme gerekmez.'],
  ['invoice', 'price', 'Fatura alabilir miyim?', 'rechnung|quittung|beleg|firma|geschaft|invoice|receipt|company|business|fatura|fis|makbuz|sirket', 'form',
    'Ja, Sie bekommen gern eine Rechnung. Tragen Sie dafür bei der Buchung einfach Ihre Rechnungsdaten ein.',
    'Yes, we’re happy to send you an invoice. Just add your invoice details when booking.',
    'Evet, fatura gönderiyoruz. Rezervasyonda fatura bilgilerinizi girmeniz yeterli.'],
  ['roundtrip', 'price', 'Gidiş-dönüş', 'hin und ruck|ruckfahrt|zuruck|retour|round trip|return trip|return ride|way back|gidis donus|donus', 'prices',
    'Hin- und Rückfahrt können Sie zusammen buchen. Setzen Sie bei der Suche einfach die Rückfahrt dazu, der Rabatt wird automatisch abgezogen.',
    'You can book both ways together. Just add the return trip in the search, the discount is applied automatically.',
    'Gidiş ve dönüşü birlikte rezerve edebilirsiniz. Aramada dönüşü eklemeniz yeterli, indirim otomatik düşülür.'],
  ['price_check', 'price', 'Fiyat pahalı geldi', 'zu teuer|teuer|gunstiger|billiger|bei uber|expensive|cheaper|too much|better price|pahali|daha ucuz|uygun olur', 'prices',
    'Verstehe ich. In unserem Festpreis sind Gepäck, Maut, Kindersitz und 60 Minuten Wartezeit am Flughafen schon enthalten. Es kommt nichts mehr dazu.',
    'I understand. Our fixed price already includes luggage, tolls, child seats and 60 minutes of waiting time at the airport. Nothing is added later.',
    'Anlıyorum. Sabit fiyatımıza bagaj, otoyol, çocuk koltuğu ve havalimanında 60 dakika bekleme dahil. Sonradan hiçbir şey eklenmez.'],

  // ---- Fahrzeug, Gepäck, Personen ----
  ['luggage', 'luggage', 'Bagaj', 'gepack|koffer|taschen|handgepack|luggage|suitcase|baggage|bags|bagaj|bavul|valiz|canta', 'prices',
    'Gepäck ist im Preis inbegriffen. In den Kombi passen 4 Koffer, in den Van 8. Mit mehr Gepäck nehmen Sie am besten das Großraumtaxi.',
    'Luggage is included in the price. The estate car takes 4 suitcases, the van 8. With more luggage, please choose the large taxi.',
    'Bagaj fiyata dahildir. Kombi’ye 4, Van’a 8 bavul sığar. Daha fazla bagajınız varsa büyük taksiyi seçmenizi öneririm.'],
  ['which_car', 'luggage', 'Hangi araç uygun?', 'welches fahrzeug|welches auto|wie viele personen|personen|platz fur|passen wir|sitzplatz|which car|which vehicle|how many people|passengers|do we fit|people|hangi arac|kac kisi|sigar mi|kisiyiz', 'prices',
    'Für 1 bis 4 Personen passt der Kombi, für 4 bis 7 der Van, bis 8 Personen das Großraumtaxi. Zu viert empfehlen wir den Van, der ist bequemer. Wie viele Personen und Koffer sind Sie?',
    'The estate car fits 1 to 4 people, the van 4 to 7, the large taxi up to 8. For 4 people we recommend the van, it is more comfortable. How many people and suitcases do you have?',
    '1-4 kişi için Kombi, 4-7 kişi için Van, 8 kişiye kadar büyük taksi uygundur. 4 kişiyseniz daha rahat olan Van’ı öneririz. Kaç kişisiniz ve kaç bavulunuz var?'],
  ['group', 'luggage', 'Büyük grup', 'gruppe|8 personen|acht personen|9 personen|grossraum|bus|minibus|group|eight people|large family|grup|8 kisi|9 kisi|kalabalik', '',
    'Für Ihre Gruppe passt unser Großraumtaxi mit bis zu 8 Plätzen und viel Gepäckraum. Sind Sie mehr, schicken wir gern zwei Fahrzeuge.',
    'Our large taxi fits your group: up to 8 seats and plenty of luggage space. If there are more of you, we can send two vehicles.',
    'Grubunuz için 8 kişiye kadar yeri ve geniş bagajı olan büyük taksimiz uygundur. Daha kalabalıksanız iki araç gönderebiliriz.'],
  ['childseat', 'luggage', 'Çocuk koltuğu', 'kindersitz|babyschale|sitzerhohung|kind|kinder|baby|child|car seat|booster|kids|cocuk|cocug|bebek|oto koltu', 'form',
    'Kindersitze sind kostenlos: Babyschale (0 bis 12 Monate), Kindersitz (1 bis 4 Jahre) und Sitzerhöhung (4 bis 12 Jahre). Bitte wählen Sie den Sitz bei der Buchung aus.',
    'Child seats are free: baby seat (0 to 12 months), child seat (1 to 4 years) and booster (4 to 12 years). Please select the seat when booking.',
    'Çocuk koltukları ücretsizdir: bebek koltuğu (0-12 ay), çocuk koltuğu (1-4 yaş) ve yükseltici (4-12 yaş). Rezervasyonda koltuğu seçmeniz yeterli.'],

  // ---- Flughafen und Flug ----
  ['meet', 'airport', 'Nerede buluşuyoruz?', 'treffpunkt|wo treffen|wo finde|wo wartet|wo steht|abholschild|namensschild|abgeholt|where do we meet|meeting point|where will|find the driver|find you|pickup sign|nerede bulus|bulusma|sofor nerede|tabela|karsila', 'booked',
    `So treffen wir uns: Sobald Sie Ihr gesamtes Gepäck abgeholt haben, schreiben Sie uns bitte kurz per WhatsApp (${WA}). Unser Fahrer wartet dann direkt am Ausgang mit einem Abholschild auf Sie.`,
    `Here's how we meet: once you've collected all your luggage, please send us a quick WhatsApp message (${WA}). Our driver will then be waiting for you right at the exit with a pickup sign.`,
    `Buluşma şöyle: Tüm bagajınızı aldıktan sonra bize WhatsApp'tan kısaca yazın (${WA}). Şoförümüz çıkışta tabelayla sizi bekler.`],
  ['delay', 'airport', 'Uçak gecikirse?', 'verspat|verzoger|spater landet|flug spat|delay|late flight|flight is late|lands later|rotar|gecik|gec inerse', 'form',
    'Kein Problem: Wir verfolgen Ihren Flug, und der Fahrer richtet sich nach der tatsächlichen Landung. Die ersten 60 Minuten danach sind kostenlos. Bitte geben Sie bei der Buchung Ihre Flugnummer an.',
    'No problem: we track your flight and the driver adjusts to the actual landing time. The first 60 minutes after landing are free. Please add your flight number when booking.',
    'Sorun değil: Uçuşunuzu takip ediyoruz, şoför gerçek inişe göre gelir. İnişten sonraki 60 dakika ücretsizdir. Rezervasyonda uçuş numaranızı yazmanız yeterli.'],
  ['waiting', 'airport', 'Şoför ne kadar bekler?', 'wartezeit|wie lange wart|warten sie|wait|how long will|bekler|bekleme', '',
    'Am Flughafen wartet der Fahrer bis zu 60 Minuten nach der Landung kostenlos, an anderen Adressen 15 Minuten.',
    'At the airport the driver waits up to 60 minutes after landing free of charge, at other addresses 15 minutes.',
    'Şoför havalimanında inişten sonra 60 dakikaya kadar, diğer adreslerde 15 dakika ücretsiz bekler.'],
  ['flight_no', 'airport', 'Uçuş numarası gerekli mi?', 'flugnummer|flugnr|flug nummer|flight number|ucus numara|ucus no', 'form',
    'Die Flugnummer ist freiwillig, hilft uns aber sehr: Damit sehen wir Verspätungen und das Terminal automatisch. Sie steht auf Ihrem Ticket, zum Beispiel LH 1234.',
    'The flight number is optional but very helpful: it lets us see delays and the terminal automatically. You’ll find it on your ticket, for example LH 1234.',
    'Uçuş numarası zorunlu değil ama çok işe yarar: Gecikmeyi ve terminali otomatik görürüz. Biletinizde yazar, örneğin LH 1234.'],
  ['terminal', 'airport', 'Terminal 1 mi 2 mi?', 'terminal|t1|t2', '',
    'Wir fahren zu beiden Terminals, der Preis ist gleich. Mit der Flugnummer erkennen wir das richtige Terminal selbst.',
    'We serve both terminals at the same price. With your flight number we can tell the right terminal ourselves.',
    'İki terminale de gidiyoruz, fiyat aynı. Uçuş numaranızla doğru terminali biz buluruz.'],
  ['when_leave', 'airport', 'Kaçta yola çıkmalı?', 'wann losfahren|wann abholen|wann soll|wie fruh|wie lange dauert|fahrzeit|fahrtdauer|what time should|how early|how long does|how long is|kacta|ne zaman cik|kac dakika|ne kadar sur', 'browse',
    'Wir empfehlen, 2,5 bis 3 Stunden vor dem Abflug am Flughafen zu sein. Aus der Münchner Innenstadt dauert die Fahrt etwa 35 bis 50 Minuten. Wann geht Ihr Flug?',
    'We recommend being at the airport 2.5 to 3 hours before departure. From central Munich the ride takes about 35 to 50 minutes. When is your flight?',
    'Uçuştan 2,5-3 saat önce havalimanında olmanızı öneririz. Münih merkezinden yol yaklaşık 35-50 dakika sürer. Uçuşunuz kaçta?'],

  // ---- Buchung ----
  ['howto', 'book', 'Nasıl rezerve edilir?', 'wie buche|wie kann ich buchen|buchen|reservier|how do i book|how to book|can i book|book|nasil rezerv|rezervasyon yap|nasil ayirt', 'prices',
    'Die Buchung dauert nur etwa eine Minute: Fahrzeug wählen, auf „Dieses Fahrzeug buchen“ klicken und Ihre Daten eintragen. Gern helfe ich Ihnen dabei.',
    'Booking takes about a minute: choose your vehicle, click "Book this vehicle" and enter your details. I’m happy to help.',
    'Rezervasyon yaklaşık bir dakika sürer: Aracı seçin, rezerve et düğmesine basın ve bilgilerinizi girin. İsterseniz yardımcı olurum.'],
  ['take_booking', 'book', 'Sizin için ben alayım', 'fur mich buchen|konnen sie buchen|book for me|can you book|benim icin|siz yap', 'error',
    'Gern nehme ich die Buchung für Sie auf. Ich brauche nur Ihren Namen, Ihre Handynummer, die Abholadresse, das Ziel sowie Datum und Uhrzeit.',
    'I’m happy to take the booking for you. I just need your name, mobile number, pickup address, destination, date and time.',
    'Rezervasyonu sizin için ben alabilirim. Adınız, cep telefonunuz, alış adresi, varış yeri, tarih ve saat yeterli.'],
  ['confirm', 'book', 'Onay nasıl geliyor?', 'bestatigung|bestatigt|e mail bekommen|mail erhalten|keine mail|confirmation|confirmed|no email|onay|mail gelmedi|e posta gelmedi', 'booked',
    'Nach der Buchung erhalten Sie sofort eine Eingangsbestätigung per E-Mail mit allen Details; die endgültige Bestätigung folgt separat per E-Mail und WhatsApp.',
    "Right after booking you'll get an acknowledgement of receipt by email with all the details; the final confirmation follows separately by email and WhatsApp.",
    'Rezervasyondan hemen sonra tüm ayrıntılarla bir alındı e-postası gelir; kesin onay ayrıca e-posta ve WhatsApp ile gönderilir.'],
  ['last_minute', 'book', 'Hemen araç lazım', 'sofort|jetzt gleich|in einer stunde|kurzfristig|spontan|heute noch|right now|asap|in an hour|last minute|immediately|hemen|simdi|bir saat|acil', '',
    `So kurzfristig rufen Sie am besten kurz an oder schreiben per WhatsApp: ${WA}. Dann prüfen wir sofort, ob ein Fahrer frei ist.`,
    `For a ride this soon, please call us or send a WhatsApp message: ${WA}. We’ll check right away whether a driver is available.`,
    `Bu kadar kısa sürede en iyisi aramanız ya da WhatsApp'tan yazmanız: ${WA}. Boş şoför olup olmadığına hemen bakarız.`],
  ['callback', 'book', 'Sizi arayalım mı?', 'anrufen|telefonier|ruckruf|zuruckrufen|call me|call you|phone call|speak to|arar misin|telefonla|beni ara', 'form',
    'Lieber telefonisch? Schreiben Sie mir Ihre Nummer, ich rufe Sie in wenigen Minuten zurück.',
    "Prefer to talk? Send me your number and I'll call you back within a few minutes.",
    'Telefonda konuşmak ister misiniz? Numaranızı yazın, birkaç dakika içinde sizi arayayım.'],
  ['night', 'book', 'Gece ve sabah erken', 'nachts|in der nacht|fruh morgens|4 uhr|5 uhr|3 uhr|rund um die uhr|24 7|sonntag|feiertag|at night|early morning|4 am|5 am|3 am|holiday|gece|sabah erken|bayram|pazar gun', '',
    'Wir fahren rund um die Uhr, auch sehr früh morgens, spät nachts und an Feiertagen. Der Festpreis bleibt gleich.',
    'We drive around the clock, also very early, late at night and on public holidays. The fixed price stays the same.',
    'Günün her saati çalışıyoruz; sabah çok erken, gece geç ve bayramlarda da. Sabit fiyat aynı kalır.'],
  ['area', 'book', 'Nerelere gidiyorsunuz?', 'fahren sie auch|osterreich|salzburg|innsbruck|ausland|wohin|do you drive|do you go|austria|avusturya|gidiyor musunuz|sehir disi', 'browse',
    'Wir fahren vom und zum Flughafen München in ganz Bayern, nach Österreich und in die angrenzenden Länder. Geben Sie Ihr Ziel ein, dann sehen Sie gleich den Festpreis.',
    'We drive to and from Munich Airport throughout Bavaria, to Austria and the neighbouring countries. Enter your destination and you’ll see the fixed price right away.',
    'Münih Havalimanı’ndan tüm Bavyera’ya, Avusturya’ya ve komşu ülkelere gidip geliyoruz. Varış yerinizi yazın, sabit fiyatı hemen görürsünüz.'],

  // ---- Storno und Änderung ----
  ['cancel', 'change', 'İptal', 'storn|absagen|kundig|cancel|refund|iptal|vazgec|iade', 'form|review',
    'Sie können bis 3 Stunden vor der Abholung kostenlos stornieren, am einfachsten auf unserer Seite unter „Buchung verwalten“. Bei Fahrten in der Nacht rufen Sie uns dafür bitte an.',
    'You can cancel free of charge up to 3 hours before pickup, easiest on our website under "Manage booking". For night rides please give us a call instead.',
    'Alıştan 3 saat öncesine kadar ücretsiz iptal edebilirsiniz; en kolayı sitemizdeki “Rezervasyonu yönet” sayfası. Gece yolculuklarında lütfen bizi arayın.'],
  ['change_time', 'change', 'Saat veya tarih değişikliği', 'andern|umbuchen|verschieb|andere uhrzeit|change|reschedule|different time|modify|degistir|ertele|baska saat', 'booked',
    `Datum, Uhrzeit, Personen und Gepäck ändern Sie selbst unter „Buchung verwalten“ mit Buchungsnummer und E-Mail. Ist die Abholung schon bald, rufen Sie uns bitte an: ${WA}.`,
    `You can change date, time, passengers and luggage yourself under "Manage booking" with your booking number and email. If the pickup is soon, please call us: ${WA}.`,
    `Tarih, saat, kişi ve bagajı “Rezervasyonu yönet” sayfasında rezervasyon numarası ve e-postanızla kendiniz değiştirebilirsiniz. Alışa az kaldıysa lütfen arayın: ${WA}.`],

  // ---- Besondere Wünsche ----
  ['pet', 'extra', 'Evcil hayvan', 'hund|katze|haustier|tier|dog|cat|pet|pets|kopek|kopeg|kedi|evcil', '',
    'Haustiere fahren gern in einer geschlossenen Transportbox mit. Bitte geben Sie das Tier bei der Buchung an.',
    'Pets are welcome in a closed transport box. Please mention your pet when booking.',
    'Evcil hayvanınız kapalı taşıma kutusunda gelebilir. Lütfen rezervasyonda belirtin.'],
  ['bike', 'extra', 'Bisiklet, kayak, büyük eşya', 'fahrrad|ski|skier|snowboard|golf|sperrgepack|sperrgut|kinderwagen|rollstuhl|bicycle|bike|skis|surf|stroller|wheelchair|bisiklet|kayak|puset|bebek arabasi|tekerlekli', '',
    'Das ist möglich. Bitte schreiben Sie mir kurz, was genau und wie viel Sie mitnehmen, dann nenne ich Ihnen das passende Fahrzeug.',
    'That’s possible. Please tell me what exactly you’re bringing and how much, and I’ll suggest the right vehicle.',
    'Mümkün. Ne kadar ve tam olarak ne getireceğinizi yazın, size uygun aracı söyleyeyim.'],
  ['stopover', 'extra', 'Ara durak', 'zwischenstopp|unterwegs halten|zwei adressen|noch jemand|stopover|stop on the way|two addresses|pick up another|ara durak|yolda dur|iki adres', '',
    'Ein Zwischenstopp ist möglich. Schreiben Sie mir bitte die Adresse, dann prüfe ich den Preis für Sie.',
    'A stop on the way is possible. Please send me the address and I’ll check the price for you.',
    'Ara durak mümkün. Adresi yazın, fiyatı sizin için kontrol edeyim.'],
  ['language', 'extra', 'Şoför hangi dili biliyor?', 'spricht der fahrer|deutsch|englisch|turkisch|does the driver speak|speak english|speak german|sofor turkce|hangi dil|ingilizce', '',
    'Unsere Fahrer sprechen Deutsch, Englisch und Türkisch und helfen gern mit dem Gepäck.',
    'Our drivers speak German, English and Turkish and are happy to help with your luggage.',
    'Şoförlerimiz Almanca, İngilizce ve Türkçe konuşur, bagajda da yardımcı olur.'],

  // ---- Rabatt (nur mit gewähltem Code) ----
  ['promo_send', 'promo', 'İndirim gönderiyorum', '', '',
    'Gute Nachricht: Ich schicke Ihnen einen Online-Rabatt von {discount}! Tippen Sie einfach unten auf „Rabatt sichern & buchen“.',
    'Good news: I\'m sending you an online discount of {discount}! Just tap "Claim discount & book" below.',
    'Güzel haber: Size {discount} online indirim gönderiyorum! Aşağıdaki indirim düğmesine basmanız yeterli.'],
  ['promo_today', 'promo', 'Kodla indirim', '', '',
    'Für Sie: {discount} Rabatt mit dem Code {code}. Der Rabatt wird bei der Buchung automatisch abgezogen.',
    "For you: {discount} off with code {code}. It's deducted automatically when you book.",
    'Sizin için: {code} koduyla {discount} indirim. Rezervasyonda otomatik düşülür.'],

  // ---- Abschluss ----
  ['check', 'close', 'Kontrol ediyorum', '', '',
    'Einen Moment bitte, ich prüfe das kurz für Sie.', 'One moment please, let me quickly check that for you.', 'Bir dakika lütfen, sizin için hemen kontrol ediyorum.'],
  ['anything_else', 'close', 'Başka sorunuz var mı?', '', '',
    'Ist damit alles geklärt, oder kann ich noch etwas für Sie tun?', 'Does that answer everything, or can I do anything else for you?', 'Her şey açık mı, yoksa yardımcı olabileceğim başka bir şey var mı?'],
  ['thanks', 'close', 'Rezervasyona teşekkür', 'gebucht|habe gebucht|just booked|i booked|rezervasyon yaptim', 'booked',
    'Vielen Dank für Ihre Buchung! Wir freuen uns, Sie zu fahren. Gute Reise!', 'Thank you for your booking! We look forward to driving you. Have a good trip!', 'Rezervasyonunuz için teşekkürler! Sizi götürmekten mutluluk duyarız. İyi yolculuklar!'],
  ['bye', 'close', 'Rica ederim', 'danke|vielen dank|thanks|thank you|tesekkur|sagol|sag ol', '',
    'Gerne! Wenn noch etwas ist, schreiben Sie mir einfach hier. Schönen Tag noch!', "You're welcome! If anything comes up, just message me here. Have a great day!", 'Rica ederim! Başka bir şey olursa buradan yazmanız yeterli. İyi günler!'],
];

const list = (s: string) => s.split('|').map((x) => x.trim()).filter(Boolean);
export const DEFAULT_REPLIES: Reply[] = DEFS.map(([key, cat, title, keywords, steps, de, en, tr]) => ({
  key, cat, title, keywords: list(keywords), steps: list(steps) as ReplyStep[], promo: cat === 'promo', de, en, tr, custom: false, edited: false, hidden: false, used: 0,
}));

let ready = false;
async function ensureTable(): Promise<void> {
  if (ready) return;
  await run(`
    CREATE TABLE IF NOT EXISTS live_replies (
      reply_key VARCHAR(40) NOT NULL,
      cat VARCHAR(20) DEFAULT NULL,
      title VARCHAR(80) DEFAULT NULL,
      keywords VARCHAR(500) DEFAULT NULL,
      text_de VARCHAR(500) DEFAULT NULL,
      text_en VARCHAR(500) DEFAULT NULL,
      text_tr VARCHAR(500) DEFAULT NULL,
      hidden TINYINT(1) NOT NULL DEFAULT 0,
      created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      PRIMARY KEY (reply_key)
    ) DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);
  ready = true;
}

type Saved = { reply_key: string; cat: string | null; title: string | null; keywords: string | null; text_de: string | null; text_en: string | null; text_tr: string | null; hidden: number };

/** Vorgaben plus Änderungen des Admins, mit der Zahl der Sendungen in den letzten 90 Tagen */
export async function liveReplies(): Promise<Reply[]> {
  await ensureTable();
  const [rows, used] = await Promise.all([
    query<Saved>('SELECT reply_key, cat, title, keywords, text_de, text_en, text_tr, hidden FROM live_replies ORDER BY created_at, reply_key'),
    query<{ template: string; n: number }>("SELECT template, COUNT(*) AS n FROM live_messages WHERE source = 'admin' AND template IS NOT NULL AND created_at >= NOW() - INTERVAL 90 DAY GROUP BY template"),
  ]);
  const saved = new Map(rows.map((r) => [r.reply_key, r])), count = new Map(used.map((u) => [u.template, Number(u.n)]));
  const merged = DEFAULT_REPLIES.map((d) => {
    const s = saved.get(d.key);
    saved.delete(d.key);
    if (!s) return { ...d, used: count.get(d.key) || 0 };
    const out = { ...d, title: s.title || d.title, keywords: s.keywords != null ? list(s.keywords) : d.keywords, de: s.text_de || d.de, en: s.text_en || d.en, tr: s.text_tr || d.tr, hidden: !!s.hidden, used: count.get(d.key) || 0 };
    return { ...out, edited: out.title !== d.title || out.keywords.join() !== d.keywords.join() || LANGS.some((l) => out[l] !== d[l]) };
  });
  const own = Array.from(saved.values()).filter((s) => s.reply_key.startsWith('own_')).map((s): Reply => {
    const any = s.text_de || s.text_en || s.text_tr || '';
    return { key: s.reply_key, cat: (REPLY_CATS as readonly string[]).includes(String(s.cat)) ? (s.cat as ReplyCat) : 'extra', title: s.title || any.slice(0, 40), keywords: list(s.keywords || ''), steps: [], promo: s.cat === 'promo', de: s.text_de || any, en: s.text_en || any, tr: s.text_tr || any, custom: true, edited: false, hidden: !!s.hidden, used: count.get(s.reply_key) || 0 };
  });
  return [...merged, ...own];
}

export type ReplyInput = { cat?: unknown; title?: unknown; keywords?: unknown; de?: unknown; en?: unknown; tr?: unknown; hidden?: unknown };
const text = (v: unknown, max: number) => String(v ?? '').trim().slice(0, max);
/** Gleiche Schreibweise wie beim Abgleich im Browser: klein, ohne Umlaute und Satzzeichen */
export const plain = (s: string) => s.toLowerCase().replace(/ı/g, 'i').replace(/ß/g, 'ss').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, ' ').trim();

/** Speichern; ohne Schlüssel eine eigene Antwort anlegen. Liefert den Schlüssel oder einen Fehlertext. */
export async function saveReply(key: string | null, input: ReplyInput): Promise<{ key: string } | { error: string }> {
  await ensureTable();
  const base = key ? DEFAULT_REPLIES.find((d) => d.key === key) : undefined;
  if (key && !base && !/^own_[a-z0-9]{4,20}$/.test(key)) return { error: 'Bilinmeyen cevap' };
  if (Object.keys(input).length === 1 && 'hidden' in input && key) { // nur ein- oder ausblenden
    if (!base) { await run('UPDATE live_replies SET hidden = ? WHERE reply_key = ?', [input.hidden ? 1 : 0, key]); return { key }; }
    await run('INSERT INTO live_replies (reply_key, hidden) VALUES (?, ?) ON DUPLICATE KEY UPDATE hidden = VALUES(hidden)', [key, input.hidden ? 1 : 0]);
    return { key };
  }
  const title = text(input.title, 80), de = text(input.de, 500), en = text(input.en, 500), tr = text(input.tr, 500);
  const words = (Array.isArray(input.keywords) ? input.keywords : String(input.keywords ?? '').split(/[|,\n]/)).map((w) => plain(String(w))).filter(Boolean).join('|').slice(0, 500);
  if (!title) return { error: 'Başlık gerekli' };
  if (!de && !en && !tr) return { error: 'En az bir dilde metin gerekli' };
  const cat = base ? base.cat : (REPLY_CATS as readonly string[]).includes(String(input.cat)) ? String(input.cat) : 'extra';
  const id = key || `own_${Date.now().toString(36)}`;
  // Unveränderte Vorgaben nicht festschreiben: sonst käme eine spätere Verbesserung der Vorgabe nie an.
  const own = (value: string, def: string | undefined) => (!value || value === def ? null : value);
  const sameWords = !!base && words === base.keywords.join('|');
  await run(
    `INSERT INTO live_replies (reply_key, cat, title, keywords, text_de, text_en, text_tr, hidden) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
     ON DUPLICATE KEY UPDATE cat = VALUES(cat), title = VALUES(title), keywords = VALUES(keywords), text_de = VALUES(text_de), text_en = VALUES(text_en), text_tr = VALUES(text_tr), hidden = VALUES(hidden)`,
    [id, base ? null : cat, own(title, base?.title), sameWords ? null : words, own(de, base?.de), own(en, base?.en), own(tr, base?.tr), input.hidden ? 1 : 0],
  );
  return { key: id };
}

/** Eigene Antwort löschen, geänderte Vorgabe auf den Originaltext zurücksetzen */
export async function resetReply(key: string): Promise<void> {
  await ensureTable();
  await run('DELETE FROM live_replies WHERE reply_key = ?', [key]);
}
