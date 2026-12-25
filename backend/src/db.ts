import mysql from 'mysql2/promise';
import bcrypt from 'bcryptjs';
import dotenv from 'dotenv';
dotenv.config();

function getDbConfig(): mysql.ConnectionOptions {
  const { DB_HOST, DB_USER, DB_PASS, DB_NAME } = process.env;
  if (!DB_HOST || !DB_USER || !DB_PASS || !DB_NAME) {
    throw new Error('Missing required DB env vars: DB_HOST, DB_USER, DB_PASS, DB_NAME must all be set.');
  }
  return {
    host: DB_HOST,
    user: DB_USER,
    password: DB_PASS,
    database: DB_NAME,
    connectTimeout: 10000,
    ssl: { rejectUnauthorized: false },
  };
}

let pool: mysql.Pool | null = null;

function getPool(): mysql.Pool {
  if (!pool) {
    pool = mysql.createPool({
      ...getDbConfig(),
      waitForConnections: true,
      connectionLimit: 5,
      queueLimit: 0,
    });
  }
  return pool;
}

export async function query<T = any>(sql: string, params: any[] = []): Promise<T[]> {
  const [rows] = await getPool().execute(sql, params);
  return rows as T[];
}

export async function run(sql: string, params: any[] = []): Promise<mysql.ResultSetHeader> {
  const [result] = await getPool().execute(sql, params);
  return result as mysql.ResultSetHeader;
}

/** Runs fn on one connection inside a transaction; rolls back if it throws. */
export async function withTransaction<T>(fn: (conn: mysql.PoolConnection) => Promise<T>): Promise<T> {
  const conn = await getPool().getConnection();
  try {
    await conn.beginTransaction();
    const out = await fn(conn);
    await conn.commit();
    return out;
  } catch (e) {
    try { await conn.rollback(); } catch { /* connection already broken */ }
    throw e;
  } finally {
    conn.release();
  }
}

/**
 * Next value of a gapless counter (number_sequences). Must run inside withTransaction
 * together with the insert that uses the number, so a failed insert rolls the counter back.
 */
export async function nextSequenceValue(conn: mysql.PoolConnection, name: string): Promise<number> {
  await conn.execute('INSERT IGNORE INTO number_sequences (name, value) VALUES (?, 0)', [name]);
  const [rows] = await conn.execute('SELECT value FROM number_sequences WHERE name = ? FOR UPDATE', [name]);
  const next = Number((rows as any[])[0]?.value || 0) + 1;
  await conn.execute('UPDATE number_sequences SET value = ? WHERE name = ?', [next, name]);
  return next;
}

export async function initializeDatabase(): Promise<void> {
  const conn = await mysql.createConnection(getDbConfig());
  try {
    await conn.execute(`
      CREATE TABLE IF NOT EXISTS bookings (
        id INT NOT NULL AUTO_INCREMENT,
        booking_number VARCHAR(50) UNIQUE NOT NULL,
        status VARCHAR(20) NOT NULL DEFAULT 'new',
        pickup_address TEXT NOT NULL,
        dropoff_address TEXT NOT NULL,
        pickup_datetime VARCHAR(50) NOT NULL,
        vehicle_type VARCHAR(20) NOT NULL,
        passengers INT NOT NULL DEFAULT 1,
        name TEXT NOT NULL,
        phone TEXT NOT NULL,
        email TEXT NOT NULL,
        flight_number TEXT,
        pickup_sign TEXT,
        child_seat TINYINT NOT NULL DEFAULT 0,
        child_seat_details TEXT,
        luggage_count INT NOT NULL DEFAULT 0,
        notes TEXT,
        distance_km DOUBLE,
        duration_minutes INT,
        price DOUBLE NOT NULL,
        payment_method VARCHAR(20) NOT NULL DEFAULT 'cash',
        card_holder TEXT,
        card_number_enc TEXT,
        card_expiry TEXT,
        card_cvv_enc TEXT,
        language VARCHAR(5) NOT NULL DEFAULT 'de',
        trip_type VARCHAR(10) NOT NULL DEFAULT 'oneway',
        return_datetime TEXT,
        fahrrad_count INT NOT NULL DEFAULT 0,
        created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
        PRIMARY KEY (id)
      )
    `);

    await conn.execute(`
      CREATE TABLE IF NOT EXISTS prices (
        id INT NOT NULL AUTO_INCREMENT,
        vehicle_type VARCHAR(20) UNIQUE NOT NULL,
        base_price DOUBLE NOT NULL,
        price_per_km DOUBLE NOT NULL,
        roundtrip_discount DOUBLE NOT NULL DEFAULT 5,
        fahrrad_price DOUBLE NOT NULL DEFAULT 10,
        fahrrad_enabled TINYINT NOT NULL DEFAULT 0,
        max_passengers INT NOT NULL DEFAULT 8,
        max_luggage INT NOT NULL DEFAULT 10,
        min_price DOUBLE NOT NULL DEFAULT 0,
        min_price_km DOUBLE NOT NULL DEFAULT 15,
        updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        PRIMARY KEY (id)
      )
    `);

    // Migration: add min_price columns if not exist
    try {
      await conn.execute(`ALTER TABLE prices ADD COLUMN min_price DOUBLE NOT NULL DEFAULT 0`);
    } catch (e: any) { if (!e.message?.includes('Duplicate column')) throw e; }
    try {
      await conn.execute(`ALTER TABLE prices ADD COLUMN min_price_km DOUBLE NOT NULL DEFAULT 15`);
    } catch (e: any) { if (!e.message?.includes('Duplicate column')) throw e; }

    // Rückruf-Anfragen. Wird hier beim Start angelegt (nicht erst beim ersten Request),
    // damit Abfragen anderer Routen — z. B. das Replay-Signal in recording.ts — sich auf
    // die Existenz der Tabelle verlassen können.
    await conn.execute(`
      CREATE TABLE IF NOT EXISTS callback_requests (
        id INT NOT NULL AUTO_INCREMENT,
        phone VARCHAR(40) NOT NULL,
        name VARCHAR(120) DEFAULT NULL,
        pickup VARCHAR(255) DEFAULT NULL,
        dropoff VARCHAR(255) DEFAULT NULL,
        price DECIMAL(10,2) DEFAULT NULL,
        distance_km DECIMAL(10,2) DEFAULT NULL,
        vehicle VARCHAR(40) DEFAULT NULL,
        trip_datetime VARCHAR(50) DEFAULT NULL,
        passengers INT DEFAULT NULL,
        duration_min INT DEFAULT NULL,
        trip_type VARCHAR(10) DEFAULT NULL,
        return_datetime VARCHAR(50) DEFAULT NULL,
        prices_seen VARCHAR(255) DEFAULT NULL,
        source_url VARCHAR(500) DEFAULT NULL,
        locale VARCHAR(5) DEFAULT NULL,
        session_id VARCHAR(64) DEFAULT NULL,
        visitor_id VARCHAR(64) DEFAULT NULL,
        status VARCHAR(20) NOT NULL DEFAULT 'open',
        note TEXT DEFAULT NULL,
        created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
        handled_at DATETIME DEFAULT NULL,
        PRIMARY KEY (id),
        INDEX idx_status_created (status, created_at),
        INDEX idx_session_id (session_id)
      ) DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    `);

    // Settings table for global configuration
    await conn.execute(`
      CREATE TABLE IF NOT EXISTS settings (
        setting_key VARCHAR(50) PRIMARY KEY,
        setting_value TEXT NOT NULL,
        updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
      )
    `);

    // Seed default settings if not exist
    const defaultSettings = [
      ['stadtfahrt_enabled', '0'],
      ['anfahrt_price_per_km', '1.70'],
      // Statistik „Uns bleibt“: Fahreranteil, Verbrauch, Dieselpreis, Partner (fährt ohne Fahreranteil)
      ['cost_driver_share_pct', '40'],
      ['cost_fuel_l_per_100km', '8.5'],
      ['cost_fuel_eur_per_l', '2.239'],
      ['cost_partner_drivers', 'M.Ali'],
      ['cost_own_drivers', 'Zeki, Saban, Muhammet'], // jeder andere Name im Kalender = Fremdfirma
      ['cost_former_drivers', 'Selahattin, Ilker, Tevfik'], // frühere Mitarbeiter, zählen weiter zu uns
      ['cost_fixed_monthly', '[]'], // [{ name: 'Versicherung', amount: 450 }] — €/Monat, anteilig je Tag
      ['zwischenstopp_enabled', '0'],
      ['plz_surcharge_enabled', '0'],
      ['bank_name', ''],
      ['bank_iban', ''],
      ['bank_bic', ''],
      ['bank_kontoinhaber', ''],
      ['company_name', 'Taxi N&N GbR'],
      ['company_address', 'Eisvogelweg 2, 85356 Freising'],
      ['company_phone', '+49 151 4162 0000'],
      ['company_email', 'info@flughafen-muenchen.taxi'],
      ['company_steuernr', ''],
      ['company_ustidnr', ''],
      ['reminder_enabled', 'true'],
      ['reminder_time', '18:00'],
      ['flight_validation_enabled', '1'],
      ['phone_validation_enabled', '1'],
      // /buchen merkt sich Formulareingaben im sessionStorage (Zurück zu /ergebnisse)
      ['booking_form_restore_enabled', '1'],
      ['card_fail_contact_enabled', '1'],
      ['flight_quota_alert_enabled', '1'],
      ['card_auto_book_enabled', '1'],
      // Adress-Vorschläge zeigen Hotels/Lokale an derselben Hausnummer (routes/maps.ts /address-places)
      ['address_poi_enabled', '1'],
      // Nacht-Stornierung: Online-Storno nachts gesperrt, Kunde muss anrufen (routes/bookings.ts)
      ['night_cancel_enabled', '1'],
      ['night_cancel_start', '20:30'],
      ['night_cancel_end', '08:30'],
      // Nacht-Bestätigung / Nacht-Stornierung: Kopie der Nacht-Mails an den Partner (leer = aus)
      ['night_confirm_partner_email', 'mali@freising.taxi'],
      ['night_cancel_partner_email', 'mali@freising.taxi'],
      // Partner-Vertretung (Admin nicht erreichbar): Start (ms) + Dauer in Std.; leerer Start = aus
      ['partner_cover_email', 'mali@freising.taxi'],
      ['partner_cover_hours', '5'],
      ['partner_cover_start', ''],
      ['portal_tracking_enabled', '1'],
      ['b2b_applications_enabled', '1'],
      // A/B rollout percentage for the /buchen checkout redesign — 'off' until Adım 3 ships.
      ['experiment_checkout_v2', 'off'],
      // Buchung verwalten: Kunde ändert Abholzeit / Personen / Gepäck selbst (routes/bookings.ts /manage/update).
      // Frist in Stunden vor der Abholung; Benachrichtigungen je Kanal einzeln schaltbar.
      ['booking_edit_enabled', '1'],
      ['booking_edit_hours', '6'],
      ['booking_edit_admin_mail', '1'],
      ['booking_edit_admin_whatsapp', '1'],
      ['booking_edit_customer_mail', '1'],
      // Hin- & Rückfahrt: Rückfahrt mit anderer Abhol-/Zieladresse (SearchBar-Link, eigener Preis je Strecke)
      ['return_address_enabled', '0'],
    ];
    for (const [key, value] of defaultSettings) {
      await conn.execute(
        `INSERT IGNORE INTO settings (setting_key, setting_value) VALUES (?, ?)`,
        [key, value]
      );
    }

    // Verlauf der Kunden-Änderungen aus „Buchung verwalten“ (alt → neu)
    await conn.execute(`
      CREATE TABLE IF NOT EXISTS booking_changes (
        id INT NOT NULL AUTO_INCREMENT,
        booking_id INT NOT NULL,
        booking_number VARCHAR(50) NOT NULL,
        changed_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
        old_pickup VARCHAR(50) DEFAULT NULL,
        new_pickup VARCHAR(50) DEFAULT NULL,
        old_passengers INT DEFAULT NULL,
        new_passengers INT DEFAULT NULL,
        old_luggage INT DEFAULT NULL,
        new_luggage INT DEFAULT NULL,
        PRIMARY KEY (id),
        INDEX idx_booking (booking_id)
      ) DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    `);

    // Migration: add anfahrt_cost to bookings
    try {
      await conn.execute(`ALTER TABLE bookings ADD COLUMN anfahrt_cost DOUBLE DEFAULT NULL`);
    } catch (e: any) { if (!e.message?.includes('Duplicate column')) throw e; }

    // Migration: add zwischenstopp_address to bookings
    try {
      await conn.execute(`ALTER TABLE bookings ADD COLUMN zwischenstopp_address TEXT DEFAULT NULL`);
    } catch (e: any) { if (!e.message?.includes('Duplicate column')) throw e; }

    // Migration: add steuersatz to bookings (7 or 19 percent, NULL = not set)
    try {
      await conn.execute(`ALTER TABLE bookings ADD COLUMN steuersatz INT DEFAULT NULL`);
    } catch (e: any) { if (!e.message?.includes('Duplicate column')) throw e; }

    // Migration: add stripe payment columns
    try {
      await conn.execute(`ALTER TABLE bookings ADD COLUMN stripe_charge_id VARCHAR(100) DEFAULT NULL`);
    } catch (e: any) { if (!e.message?.includes('Duplicate column')) throw e; }
    try {
      await conn.execute(`ALTER TABLE bookings ADD COLUMN stripe_payment_date DATETIME DEFAULT NULL`);
    } catch (e: any) { if (!e.message?.includes('Duplicate column')) throw e; }
    try {
      await conn.execute(`ALTER TABLE bookings ADD COLUMN stripe_payout_id VARCHAR(100) DEFAULT NULL`);
    } catch (e: any) { if (!e.message?.includes('Duplicate column')) throw e; }

    // Migration: add promo code columns to bookings
    try {
      await conn.execute(`ALTER TABLE bookings ADD COLUMN promo_code VARCHAR(50) DEFAULT NULL`);
    } catch (e: any) { if (!e.message?.includes('Duplicate column')) throw e; }
    try {
      await conn.execute(`ALTER TABLE bookings ADD COLUMN discount_amount DOUBLE DEFAULT NULL`);
    } catch (e: any) { if (!e.message?.includes('Duplicate column')) throw e; }

    // Migration: add flight validation columns to bookings
    try {
      await conn.execute(`ALTER TABLE bookings ADD COLUMN flight_validated VARCHAR(2) DEFAULT NULL`);
    } catch (e: any) { if (!e.message?.includes('Duplicate column')) throw e; }
    try {
      await conn.execute(`ALTER TABLE bookings ADD COLUMN flight_info TEXT DEFAULT NULL`);
    } catch (e: any) { if (!e.message?.includes('Duplicate column')) throw e; }

    // Migration: add phone validation columns to bookings.
    // `phone` keeps whatever the customer typed; these hold the derived values, so
    // existing rows stay untouched and simply carry NULL.
    try {
      await conn.execute(`ALTER TABLE bookings ADD COLUMN phone_e164 VARCHAR(20) DEFAULT NULL`);
    } catch (e: any) { if (!e.message?.includes('Duplicate column')) throw e; }
    try {
      await conn.execute(`ALTER TABLE bookings ADD COLUMN phone_line_type VARCHAR(24) DEFAULT NULL`);
    } catch (e: any) { if (!e.message?.includes('Duplicate column')) throw e; }

    // Migration: add kombinierbar to promotions
    try {
      await conn.execute(`ALTER TABLE promotions ADD COLUMN kombinierbar TINYINT(1) NOT NULL DEFAULT 0`);
    } catch (e: any) { if (!e.message?.includes('Duplicate column')) throw e; }

    // Migration: add show_banner to promotions
    try {
      await conn.execute(`ALTER TABLE promotions ADD COLUMN show_banner TINYINT(1) NOT NULL DEFAULT 1`);
    } catch (e: any) { if (!e.message?.includes('Duplicate column')) throw e; }

    // Promotions table
    await conn.execute(`
      CREATE TABLE IF NOT EXISTS promotions (
        id INT NOT NULL AUTO_INCREMENT,
        code VARCHAR(50) UNIQUE NOT NULL,
        type ENUM('fixed','percent') NOT NULL,
        value DECIMAL(10,2) NOT NULL,
        start_date DATE NOT NULL,
        end_date DATE NOT NULL,
        max_uses INT DEFAULT NULL,
        used_count INT NOT NULL DEFAULT 0,
        active TINYINT(1) NOT NULL DEFAULT 1,
        description VARCHAR(255) DEFAULT NULL,
        created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
        PRIMARY KEY (id)
      )
    `);

    // Persönliche Gutschein-Links (Rabatte → „Kişisel indirim“): einmaliger Code für einen Kunden,
    // per E-Mail verschickt; erscheint nicht in Banner, Code-Feld oder Live-Chat-Liste.
    for (const ddl of [
      `ALTER TABLE promotions ADD COLUMN personal TINYINT(1) NOT NULL DEFAULT 0`,
      `ALTER TABLE promotions ADD COLUMN recipient_name VARCHAR(120) DEFAULT NULL`,
      `ALTER TABLE promotions ADD COLUMN recipient_email VARCHAR(190) DEFAULT NULL`,
      `ALTER TABLE promotions ADD COLUMN recipient_lang VARCHAR(2) DEFAULT NULL`,
      `ALTER TABLE promotions ADD COLUMN reason VARCHAR(20) DEFAULT NULL`,
      `ALTER TABLE promotions ADD COLUMN email_subject VARCHAR(255) DEFAULT NULL`,
      `ALTER TABLE promotions ADD COLUMN email_message TEXT DEFAULT NULL`,
      `ALTER TABLE promotions ADD COLUMN sent_at DATETIME DEFAULT NULL`,
      // Marketing-Kampagne, die den Code erzeugt hat; Höchstbetrag in € (NULL = ohne Deckel)
      `ALTER TABLE promotions ADD COLUMN campaign_id INT DEFAULT NULL`,
      `ALTER TABLE promotions ADD COLUMN max_amount DECIMAL(10,2) DEFAULT NULL`,
    ]) {
      try { await conn.execute(ddl); } catch (e: any) { if (!e.message?.includes('Duplicate column')) throw e; }
    }

    // Zustellung der Buchungsmails (services/mailRetry.ts). mail_attempts NULL = Altbuchung, nie nachsenden.
    for (const ddl of [
      `ALTER TABLE bookings ADD COLUMN mail_admin_sent_at DATETIME DEFAULT NULL`,
      `ALTER TABLE bookings ADD COLUMN mail_customer_sent_at DATETIME DEFAULT NULL`,
      `ALTER TABLE bookings ADD COLUMN mail_attempts INT DEFAULT NULL`,
      `ALTER TABLE bookings ADD COLUMN mail_last_error VARCHAR(255) DEFAULT NULL`,
    ]) {
      try { await conn.execute(ddl); } catch (e: any) { if (!e.message?.includes('Duplicate column')) throw e; }
    }

    // Rückfahrt mit anderer Adresse. Alle NULL = Rückfahrt ist die umgekehrte Hinfahrt (utils/returnLeg.ts).
    // oneway_leg_price / return_price: Einzelpreis je Strecke vor Hin-&-Rück-Rabatt (Mail/Rechnung).
    for (const ddl of [
      `ALTER TABLE bookings ADD COLUMN return_pickup_address TEXT DEFAULT NULL`,
      `ALTER TABLE bookings ADD COLUMN return_dropoff_address TEXT DEFAULT NULL`,
      `ALTER TABLE bookings ADD COLUMN return_pickup_lat DOUBLE DEFAULT NULL`,
      `ALTER TABLE bookings ADD COLUMN return_pickup_lng DOUBLE DEFAULT NULL`,
      `ALTER TABLE bookings ADD COLUMN return_dropoff_lat DOUBLE DEFAULT NULL`,
      `ALTER TABLE bookings ADD COLUMN return_dropoff_lng DOUBLE DEFAULT NULL`,
      `ALTER TABLE bookings ADD COLUMN return_distance_km DOUBLE DEFAULT NULL`,
      `ALTER TABLE bookings ADD COLUMN return_duration_minutes INT DEFAULT NULL`,
      `ALTER TABLE bookings ADD COLUMN return_flight_number VARCHAR(20) DEFAULT NULL`,
      `ALTER TABLE bookings ADD COLUMN oneway_leg_price DOUBLE DEFAULT NULL`,
      `ALTER TABLE bookings ADD COLUMN return_price DOUBLE DEFAULT NULL`,
      // Zwischenstopp: 'hin' | 'rueck' | 'beide' (utils/stopLeg.ts). NULL = Altbuchung.
      `ALTER TABLE bookings ADD COLUMN zwischenstopp_leg VARCHAR(10) DEFAULT NULL`,
    ]) {
      try { await conn.execute(ddl); } catch (e: any) { if (!e.message?.includes('Duplicate column')) throw e; }
    }

    // Marketing (Admin → Marketing): versendete Kampagnen und Abmeldungen (UWG §7 Abs. 3)
    await conn.execute(`
      CREATE TABLE IF NOT EXISTS marketing_campaigns (
        id INT NOT NULL AUTO_INCREMENT,
        occasion_id VARCHAR(60) DEFAULT NULL,
        occasion_year INT DEFAULT NULL,
        status ENUM('sending','sent','skipped') NOT NULL DEFAULT 'sending',
        subject VARCHAR(255) DEFAULT NULL,
        recipients INT NOT NULL DEFAULT 0,
        sent INT NOT NULL DEFAULT 0,
        failed INT NOT NULL DEFAULT 0,
        discount_percent DECIMAL(5,2) DEFAULT NULL,
        discount_max DECIMAL(10,2) DEFAULT NULL,
        discount_until DATE DEFAULT NULL,
        langs VARCHAR(60) DEFAULT NULL,
        created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
        PRIMARY KEY (id),
        KEY idx_occasion (occasion_id, occasion_year)
      ) DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    `);
    await conn.execute(`
      CREATE TABLE IF NOT EXISTS marketing_campaign_recipients (
        campaign_id INT NOT NULL,
        email VARCHAR(190) NOT NULL,
        PRIMARY KEY (campaign_id, email),
        KEY idx_email (email)
      ) DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    `);
    // Marketing: vom Admin ausgewählte Kontakte der alten Website (Kalender/CSV) — bleiben gespeichert
    await conn.execute(`
      CREATE TABLE IF NOT EXISTS marketing_picked (
        email VARCHAR(190) NOT NULL,
        name VARCHAR(120) DEFAULT NULL,
        created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
        PRIMARY KEY (email)
      ) DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    `);
    await conn.execute(`
      CREATE TABLE IF NOT EXISTS marketing_optout (
        email VARCHAR(190) NOT NULL,
        campaign_id INT DEFAULT NULL,
        source VARCHAR(20) NOT NULL DEFAULT 'link',
        created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
        PRIMARY KEY (email)
      ) DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    `);

    await conn.execute(`
      CREATE TABLE IF NOT EXISTS plz_surcharges (
        id INT NOT NULL AUTO_INCREMENT,
        plz VARCHAR(10) NOT NULL,
        stadt VARCHAR(100) NOT NULL DEFAULT '',
        surcharge DOUBLE NOT NULL DEFAULT 10,
        updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        PRIMARY KEY (id),
        UNIQUE KEY (plz)
      )
    `);
    // Migration: Mindestpreis je PLZ (0 = keiner)
    try {
      await conn.execute(`ALTER TABLE plz_surcharges ADD COLUMN min_price DOUBLE NOT NULL DEFAULT 0`);
    } catch (e: any) { if (!e.message?.includes('Duplicate column')) throw e; }

    // Pflichtfahrgebiet: global config (single row, id=1)
    await conn.execute(`
      CREATE TABLE IF NOT EXISTS pflichtgebiet_config (
        id INT NOT NULL DEFAULT 1,
        enabled TINYINT NOT NULL DEFAULT 0,
        mode VARCHAR(10) NOT NULL DEFAULT 'floor',
        radius_km DOUBLE NOT NULL DEFAULT 50,
        roundtrip_discount_enabled TINYINT NOT NULL DEFAULT 1,
        airport_enabled TINYINT NOT NULL DEFAULT 1,
        airport_lat DOUBLE NOT NULL DEFAULT 48.3538,
        airport_lng DOUBLE NOT NULL DEFAULT 11.7861,
        betriebssitz_enabled TINYINT NOT NULL DEFAULT 1,
        betriebssitz_lat DOUBLE NOT NULL DEFAULT 48.4028,
        betriebssitz_lng DOUBLE NOT NULL DEFAULT 11.7489,
        updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        PRIMARY KEY (id)
      )
    `);
    await conn.execute(`INSERT IGNORE INTO pflichtgebiet_config (id) VALUES (1)`);
    try {
      await conn.execute(`ALTER TABLE pflichtgebiet_config ADD COLUMN ip_bypass_enabled TINYINT NOT NULL DEFAULT 0`);
    } catch (e: any) { if (!e.message?.includes('Duplicate column')) throw e; }
    try {
      await conn.execute(`ALTER TABLE pflichtgebiet_config ADD COLUMN ip_bypass_distance_km DOUBLE NOT NULL DEFAULT 100`);
    } catch (e: any) { if (!e.message?.includes('Duplicate column')) throw e; }

    // Pflichtfahrgebiet: mandatory tariff per vehicle type
    await conn.execute(`
      CREATE TABLE IF NOT EXISTS pflichtgebiet_tarife (
        vehicle_type VARCHAR(20) NOT NULL,
        grundgebuehr DOUBLE NOT NULL DEFAULT 4.20,
        min_per_km DOUBLE NOT NULL DEFAULT 2.50,
        updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        PRIMARY KEY (vehicle_type)
      )
    `);
    for (const vt of ['kombi', 'van', 'grossraumtaxi']) {
      await conn.execute(
        `INSERT IGNORE INTO pflichtgebiet_tarife (vehicle_type) VALUES (?)`,
        [vt]
      );
    }

    // Fixed-price routes (Festpreisrouten) — legally mandated prices for specific routes
    await conn.execute(`
      CREATE TABLE IF NOT EXISTS fixed_routes (
        id INT NOT NULL AUTO_INCREMENT,
        name VARCHAR(120) NOT NULL,
        pickup_keywords TEXT NOT NULL,
        dropoff_keywords TEXT NOT NULL,
        price_kombi DOUBLE NOT NULL DEFAULT 0,
        price_van DOUBLE NOT NULL DEFAULT 0,
        price_grossraumtaxi DOUBLE NOT NULL DEFAULT 0,
        bidirectional TINYINT NOT NULL DEFAULT 1,
        enabled TINYINT NOT NULL DEFAULT 1,
        created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        PRIMARY KEY (id)
      )
    `);
    await conn.execute(`
      INSERT IGNORE INTO fixed_routes (id, name, pickup_keywords, dropoff_keywords, price_kombi, price_van, price_grossraumtaxi, bidirectional)
      VALUES (1, 'Flughafen München ↔ Neue Messe München', 'flughafen münchen,munich airport,flughafen munchen,muc terminal,muc t1,muc t2', 'neue messe,messesee,81829,messe münchen,messe munchen,messe riem,messestadt', 94, 94, 94, 1)
    `);

    // Pflichtgebiet PLZ exclusions (places within radius but legally outside the zone)
    await conn.execute(`
      CREATE TABLE IF NOT EXISTS pflichtgebiet_exclusions (
        id INT AUTO_INCREMENT PRIMARY KEY,
        plz VARCHAR(5) NOT NULL,
        ort VARCHAR(120) NOT NULL DEFAULT '',
        enabled TINYINT NOT NULL DEFAULT 1,
        updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        UNIQUE KEY (plz)
      )
    `);
    const exclusionSeeds: [string, string][] = [
      // Stadt Landshut
      ['84028','Landshut'],['84030','Landshut/Ergolding'],['84032','Landshut/Altdorf'],['84034','Landshut'],['84036','Landshut/Kumhausen'],
      // Landkreis Landshut (innerhalb ~50km)
      ['84051','Essenbach'],['84056','Rottenburg a.d.Laaber'],['84061','Ergoldsbach'],['84079','Bruckberg'],
      ['84088','Neufahrn i.NB'],['84092','Bayerbach'],['84095','Furth'],['84098','Hohenthann'],
      ['84100','Niederaichbach'],['84101','Obersüßbach'],['84103','Postau'],['84107','Weihmichl'],['84109','Wörth a.d.Isar'],
      // Landkreis Dachau
      ['85221','Dachau'],['85229','Markt Indersdorf'],['85232','Bergkirchen'],['85235','Odelzhausen'],
      ['85238','Petershausen'],['85241','Hebertshausen'],['85244','Röhrmoos'],['85247','Schwabhausen'],
      ['85250','Altomünster'],['85253','Erdweg'],['85254','Sulzemoos'],['85256','Vierkirchen'],
      ['85258','Weichs'],['85757','Karlsfeld'],['85778','Haimhausen'],['86567','Hilgertshausen-Tandern'],
      // Landkreis Pfaffenhofen a.d.Ilm
      ['85077','Manching'],['85084','Reichertshofen'],['85088','Vohburg a.d.Donau'],['85107','Baar-Ebenhausen'],
      ['85119','Ernsgaden'],['85126','Münchsmünster'],['85276','Pfaffenhofen a.d.Ilm'],['85283','Wolnzach'],
      ['85290','Geisenfeld'],['85293','Reichertshausen'],['85296','Rohrbach'],['85298','Scheyern'],
      ['85301','Schweitenkirchen'],['85302','Gerolsbach'],['85304','Ilmmünster'],['85305','Jetzendorf'],
      ['85309','Pörnbach'],['86558','Hohenwart'],
      // Landkreis Ebersberg
      ['83550','Emmering (Ebersberg)'],['83553','Frauenneuharting'],['85560','Ebersberg'],['85567','Grafing/Bruck'],
      ['85570','Markt Schwaben'],['85586','Poing'],['85591','Vaterstetten'],['85604','Zorneding'],
      ['85614','Kirchseeon'],['85617','Aßling'],['85625','Glonn/Baiern'],['85643','Steinhöring'],
      ['85646','Anzing'],['85652','Pliening'],['85658','Egmating'],['85661','Forstinning'],
      ['85664','Hohenlinden'],['85665','Moosach'],
      // Landkreis Fürstenfeldbruck
      ['82110','Germering'],['82140','Olching'],['82178','Puchheim'],['82194','Gröbenzell'],
      ['82216','Maisach'],['82223','Eichenau'],['82239','Alling'],['82256','Fürstenfeldbruck'],
      ['82272','Moorenweis'],['82275','Emmering (FFB)'],['82276','Adelshofen'],['82278','Althegnenberg'],
      ['82281','Egenhofen'],['82284','Grafrath'],['82285','Hattenhofen'],['82287','Jesenwang'],
      ['82288','Kottgeisering'],['82290','Landsberied'],['82291','Mammendorf'],['82293','Mittelstetten'],
      // Landkreis Starnberg
      ['82131','Gauting'],['82205','Gilching'],['82211','Herrsching a.Ammersee'],
      ['82229','Seefeld'],['82234','Weßling'],['82237','Wörthsee'],['82266','Inning a.Ammersee'],
      ['82319','Starnberg'],['82327','Tutzing'],['82335','Berg'],['82340','Feldafing'],
      ['82343','Pöcking'],['82346','Andechs'],
    ];
    for (const [plz, ort] of exclusionSeeds) {
      await conn.execute(`INSERT IGNORE INTO pflichtgebiet_exclusions (plz, ort) VALUES (?, ?)`, [plz, ort]);
    }
    // 82152 Krailling/Planegg = LK München (Pflichtfahrgebiet), yanlışlıkla eklenmişti
    await conn.execute(`DELETE FROM pflichtgebiet_exclusions WHERE plz = '82152'`);

    // Drivers (Fahrer) table for live tracking
    await conn.execute(`
      CREATE TABLE IF NOT EXISTS drivers (
        id INT NOT NULL AUTO_INCREMENT,
        name VARCHAR(120) NOT NULL,
        phone VARCHAR(40) NOT NULL DEFAULT '',
        vehicle_plate VARCHAR(40) NOT NULL DEFAULT '',
        vehicle_model VARCHAR(80) NOT NULL DEFAULT '',
        active TINYINT(1) NOT NULL DEFAULT 1,
        created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
        PRIMARY KEY (id)
      )
    `);

    // Migration: driver tracking columns on bookings
    const bookingDriverCols = [
      `ALTER TABLE bookings ADD COLUMN assigned_driver_id INT DEFAULT NULL`,
      `ALTER TABLE bookings ADD COLUMN driver_status VARCHAR(20) DEFAULT NULL`,
      `ALTER TABLE bookings ADD COLUMN driver_lat DOUBLE DEFAULT NULL`,
      `ALTER TABLE bookings ADD COLUMN driver_lng DOUBLE DEFAULT NULL`,
      `ALTER TABLE bookings ADD COLUMN driver_location_updated_at DATETIME DEFAULT NULL`,
      `ALTER TABLE bookings ADD COLUMN pickup_lat DOUBLE DEFAULT NULL`,
      `ALTER TABLE bookings ADD COLUMN pickup_lng DOUBLE DEFAULT NULL`,
      `ALTER TABLE bookings ADD COLUMN customer_lat DOUBLE DEFAULT NULL`,
      `ALTER TABLE bookings ADD COLUMN customer_lng DOUBLE DEFAULT NULL`,
      `ALTER TABLE bookings ADD COLUMN customer_location_updated_at DATETIME DEFAULT NULL`,
    ];
    for (const stmt of bookingDriverCols) {
      try { await conn.execute(stmt); }
      catch (e: any) { if (!e.message?.includes('Duplicate column')) throw e; }
    }

    // Live-tracking v2: fix quality + device time per ride, the full ride lifecycle
    // (enroute → arrived → onboard → completed) with timestamps, the airport meeting-point
    // override, and one-shot markers so customer e-mails / admin alerts fire only once.
    const trackingV2BookingCols = [
      `ALTER TABLE bookings ADD COLUMN driver_accuracy FLOAT DEFAULT NULL`,
      `ALTER TABLE bookings ADD COLUMN driver_heading FLOAT DEFAULT NULL`,
      `ALTER TABLE bookings ADD COLUMN driver_speed FLOAT DEFAULT NULL`,
      `ALTER TABLE bookings ADD COLUMN driver_fix_at DATETIME DEFAULT NULL`,
      `ALTER TABLE bookings ADD COLUMN driver_source VARCHAR(10) DEFAULT NULL`,
      `ALTER TABLE bookings ADD COLUMN driver_enroute_at DATETIME DEFAULT NULL`,
      `ALTER TABLE bookings ADD COLUMN driver_arrived_at DATETIME DEFAULT NULL`,
      `ALTER TABLE bookings ADD COLUMN driver_onboard_at DATETIME DEFAULT NULL`,
      `ALTER TABLE bookings ADD COLUMN driver_completed_at DATETIME DEFAULT NULL`,
      `ALTER TABLE bookings ADD COLUMN dropoff_lat DOUBLE DEFAULT NULL`,
      `ALTER TABLE bookings ADD COLUMN dropoff_lng DOUBLE DEFAULT NULL`,
      `ALTER TABLE bookings ADD COLUMN meeting_point VARCHAR(20) DEFAULT NULL`,
      `ALTER TABLE bookings ADD COLUMN customer_accuracy FLOAT DEFAULT NULL`,
      `ALTER TABLE bookings ADD COLUMN tracking_mail_link_at DATETIME DEFAULT NULL`,
      `ALTER TABLE bookings ADD COLUMN tracking_mail_enroute_at DATETIME DEFAULT NULL`,
      `ALTER TABLE bookings ADD COLUMN tracking_mail_arrived_at DATETIME DEFAULT NULL`,
      `ALTER TABLE bookings ADD COLUMN tracking_gps_lost_at DATETIME DEFAULT NULL`,
    ];
    for (const stmt of trackingV2BookingCols) {
      try { await conn.execute(stmt); }
      catch (e: any) { if (!e.message?.includes('Duplicate column')) throw e; }
    }

    // Drivers: a revocable personal app link (token_version), a Traccar device id for
    // background GPS, the app language, and the last fix — kept only while on a ride.
    const trackingV2DriverCols = [
      `ALTER TABLE drivers ADD COLUMN app_token_version INT NOT NULL DEFAULT 1`,
      `ALTER TABLE drivers ADD COLUMN traccar_device_id VARCHAR(64) DEFAULT NULL`,
      `ALTER TABLE drivers ADD COLUMN language VARCHAR(5) NOT NULL DEFAULT 'de'`,
      `ALTER TABLE drivers ADD COLUMN last_lat DOUBLE DEFAULT NULL`,
      `ALTER TABLE drivers ADD COLUMN last_lng DOUBLE DEFAULT NULL`,
      `ALTER TABLE drivers ADD COLUMN last_accuracy FLOAT DEFAULT NULL`,
      `ALTER TABLE drivers ADD COLUMN last_heading FLOAT DEFAULT NULL`,
      `ALTER TABLE drivers ADD COLUMN last_fix_at DATETIME DEFAULT NULL`,
      `ALTER TABLE drivers ADD COLUMN last_source VARCHAR(10) DEFAULT NULL`,
      `ALTER TABLE drivers ADD COLUMN last_seen_app_at DATETIME DEFAULT NULL`,
    ];
    for (const stmt of trackingV2DriverCols) {
      try { await conn.execute(stmt); }
      catch (e: any) { if (!e.message?.includes('Duplicate column')) throw e; }
    }
    try { await conn.execute(`ALTER TABLE drivers ADD UNIQUE INDEX uq_traccar_device (traccar_device_id)`); }
    catch (e: any) { if (!/Duplicate key name/i.test(e.message || '')) throw e; }
    try { await conn.execute(`ALTER TABLE bookings ADD INDEX idx_driver_active (assigned_driver_id, driver_status)`); }
    catch (e: any) { if (!/Duplicate key name/i.test(e.message || '')) throw e; }

    // Tracking configuration lives in its own single-row table rather than `settings`:
    // GET /api/settings is public and returns every row, and this config carries the
    // admin alert e-mail address.
    await conn.execute(`
      CREATE TABLE IF NOT EXISTS tracking_config (
        id TINYINT NOT NULL,
        config_json TEXT NOT NULL,
        updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        PRIMARY KEY (id)
      )
    `);

    // Server alert e-mails (services/alertCenter.ts): the admin's switches, and the
    // cooldowns / sent markers that used to live in memory and reset on every restart.
    await conn.execute(`
      CREATE TABLE IF NOT EXISTS alert_config (
        id TINYINT NOT NULL,
        config_json TEXT NOT NULL,
        updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        PRIMARY KEY (id)
      )
    `);
    await conn.execute(`
      CREATE TABLE IF NOT EXISTS alert_state (
        state_key VARCHAR(100) NOT NULL,
        state_value TEXT NOT NULL,
        updated_at DATETIME NOT NULL,
        PRIMARY KEY (state_key)
      )
    `);

    // Google Calendar events already seen by the new-ride mail (services/calendarRideAlert.ts);
    // pending = waiting for the once-a-day mail, snapshot = what that mail shows.
    await conn.execute(`
      CREATE TABLE IF NOT EXISTS calendar_ride_alerts (
        uid VARCHAR(255) NOT NULL,
        ride_time VARCHAR(16) NOT NULL,
        pending TINYINT(1) NOT NULL DEFAULT 0,
        snapshot TEXT NULL,
        seen_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
        PRIMARY KEY (uid)
      )
    `);
    // What the entry was when first seen: an entry that starts as a bare title ('other') and later
    // gets a route / price becomes a ride and is announced then.
    try { await conn.execute(`ALTER TABLE calendar_ride_alerts ADD COLUMN kind_seen VARCHAR(16) DEFAULT NULL`); } catch { /* exists */ }

    // SEO (services/seo/*): Search Console data, site audit, page speed, task states.
    await conn.execute(`
      CREATE TABLE IF NOT EXISTS seo_gsc_daily (
        row_hash CHAR(40) NOT NULL,
        date DATE NOT NULL,
        query VARCHAR(500) NOT NULL,
        page VARCHAR(700) NOT NULL,
        device VARCHAR(10) NOT NULL,
        clicks INT NOT NULL DEFAULT 0,
        impressions INT NOT NULL DEFAULT 0,
        position DOUBLE NOT NULL DEFAULT 0,
        PRIMARY KEY (row_hash),
        KEY idx_seo_gsc_date (date),
        KEY idx_seo_gsc_query (query(100), date)
      ) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci
    `);
    await conn.execute(`
      CREATE TABLE IF NOT EXISTS seo_gsc_totals (
        date DATE NOT NULL,
        device VARCHAR(10) NOT NULL,
        clicks INT NOT NULL DEFAULT 0,
        impressions INT NOT NULL DEFAULT 0,
        position DOUBLE NOT NULL DEFAULT 0,
        PRIMARY KEY (date, device)
      )
    `);
    await conn.execute(`
      CREATE TABLE IF NOT EXISTS seo_audit_pages (
        url_hash CHAR(40) NOT NULL,
        url VARCHAR(700) NOT NULL,
        status INT DEFAULT NULL,
        ms INT DEFAULT NULL,
        title VARCHAR(500) DEFAULT NULL,
        meta VARCHAR(1000) DEFAULT NULL,
        h1_count INT DEFAULT NULL,
        canonical VARCHAR(700) DEFAULT NULL,
        noindex TINYINT NOT NULL DEFAULT 0,
        hreflang_count INT DEFAULT NULL,
        schema_types VARCHAR(500) DEFAULT NULL,
        word_count INT DEFAULT NULL,
        alt_ratio DOUBLE DEFAULT NULL,
        internal_links INT DEFAULT NULL,
        checked_at DATETIME NOT NULL,
        PRIMARY KEY (url_hash)
      ) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci
    `);
    await conn.execute(`
      CREATE TABLE IF NOT EXISTS seo_backlink_imports (
        id INT NOT NULL AUTO_INCREMENT,
        filename VARCHAR(200) DEFAULT NULL,
        kind VARCHAR(10) NOT NULL,
        rows_count INT NOT NULL DEFAULT 0,
        created_at DATETIME NOT NULL,
        PRIMARY KEY (id)
      ) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci
    `);
    await conn.execute(`
      CREATE TABLE IF NOT EXISTS seo_backlinks (
        id INT NOT NULL AUTO_INCREMENT,
        import_id INT NOT NULL,
        domain VARCHAR(255) NOT NULL,
        url VARCHAR(1000) DEFAULT NULL,
        target VARCHAR(1000) DEFAULT NULL,
        links INT DEFAULT NULL,
        last_crawled DATE DEFAULT NULL,
        PRIMARY KEY (id),
        KEY idx_seo_backlinks_import (import_id, domain)
      ) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci
    `);
    // Website check (SEO tab): presence / findability / security / speed.
    await conn.execute(`
      CREATE TABLE IF NOT EXISTS seo_site_checks (
        id INT NOT NULL AUTO_INCREMENT,
        created_at DATETIME NOT NULL,
        overall INT NOT NULL DEFAULT 0,
        result LONGTEXT NOT NULL,
        PRIMARY KEY (id)
      ) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci
    `);
    // Google index monitor (SEO → Indexierung): URL Inspection result per sitemap URL + daily totals.
    await conn.execute(`
      CREATE TABLE IF NOT EXISTS seo_index_pages (
        url_hash CHAR(40) NOT NULL,
        url VARCHAR(600) NOT NULL,
        in_sitemap TINYINT(1) NOT NULL DEFAULT 1,
        first_seen DATETIME NOT NULL,
        verdict VARCHAR(40) DEFAULT NULL,
        coverage VARCHAR(200) DEFAULT NULL,
        indexing_state VARCHAR(40) DEFAULT NULL,
        page_fetch VARCHAR(40) DEFAULT NULL,
        robots VARCHAR(40) DEFAULT NULL,
        google_canonical VARCHAR(600) DEFAULT NULL,
        user_canonical VARCHAR(600) DEFAULT NULL,
        last_crawl DATETIME DEFAULT NULL,
        crawled_as VARCHAR(40) DEFAULT NULL,
        checked_at DATETIME DEFAULT NULL,
        error VARCHAR(255) DEFAULT NULL,
        indexed_since DATETIME DEFAULT NULL,
        dropped_at DATETIME DEFAULT NULL,
        PRIMARY KEY (url_hash),
        KEY idx_seo_index_checked (in_sitemap, checked_at)
      ) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci
    `);
    await conn.execute(`
      CREATE TABLE IF NOT EXISTS seo_index_daily (
        date DATE NOT NULL,
        total INT NOT NULL DEFAULT 0,
        indexed INT NOT NULL DEFAULT 0,
        not_indexed INT NOT NULL DEFAULT 0,
        PRIMARY KEY (date)
      ) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci
    `);

    // Sprache der Sammelrechnung (Kalender: aus der Terminbeschreibung). Bestehende = Deutsch.
    try {
      await conn.execute(`ALTER TABLE company_invoices ADD COLUMN lang VARCHAR(2) NOT NULL DEFAULT 'de'`);
    } catch (e: any) { if (!e.message?.includes('Duplicate column')) throw e; }

    // Zahlungsart der Sammelrechnung: Überweisung (auf Rechnung) oder bereits bar / per Karte bezahlt
    try {
      await conn.execute(`ALTER TABLE company_invoices ADD COLUMN zahlungsart VARCHAR(20) NOT NULL DEFAULT 'ueberweisung'`);
    } catch (e: any) { if (!e.message?.includes('Duplicate column')) throw e; }

    // ---- Google Ads coach (routes/ads-v2.ts, services/ads/*) ----
    await conn.execute(`
      CREATE TABLE IF NOT EXISTS ads_imports (
        id INT NOT NULL AUTO_INCREMENT,
        kind VARCHAR(20) NOT NULL,
        filename VARCHAR(200) DEFAULT NULL,
        rows_count INT NOT NULL DEFAULT 0,
        period_from DATE DEFAULT NULL,
        period_to DATE DEFAULT NULL,
        created_at DATETIME NOT NULL,
        PRIMARY KEY (id)
      ) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci
    `);
    await conn.execute(`
      CREATE TABLE IF NOT EXISTS ads_campaign_stats (
        id INT NOT NULL AUTO_INCREMENT,
        import_id INT NOT NULL,
        day DATE DEFAULT NULL,
        campaign VARCHAR(255) NOT NULL,
        campaign_id VARCHAR(40) DEFAULT NULL,
        status VARCHAR(40) DEFAULT NULL,
        budget DOUBLE DEFAULT NULL,
        cost DOUBLE NOT NULL DEFAULT 0,
        clicks INT NOT NULL DEFAULT 0,
        impressions INT NOT NULL DEFAULT 0,
        conversions DOUBLE NOT NULL DEFAULT 0,
        conv_value DOUBLE NOT NULL DEFAULT 0,
        impr_share DOUBLE DEFAULT NULL,
        lost_budget DOUBLE DEFAULT NULL,
        lost_rank DOUBLE DEFAULT NULL,
        PRIMARY KEY (id),
        KEY idx_ads_camp_day (day, campaign(100)),
        KEY idx_ads_camp_import (import_id)
      ) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci
    `);
    await conn.execute(`
      CREATE TABLE IF NOT EXISTS ads_search_terms (
        id INT NOT NULL AUTO_INCREMENT,
        import_id INT NOT NULL,
        term VARCHAR(500) NOT NULL,
        keyword VARCHAR(255) DEFAULT NULL,
        match_type VARCHAR(40) DEFAULT NULL,
        campaign VARCHAR(255) DEFAULT NULL,
        ad_group VARCHAR(255) DEFAULT NULL,
        added_status VARCHAR(60) DEFAULT NULL,
        clicks INT NOT NULL DEFAULT 0,
        impressions INT NOT NULL DEFAULT 0,
        cost DOUBLE NOT NULL DEFAULT 0,
        conversions DOUBLE NOT NULL DEFAULT 0,
        conv_value DOUBLE NOT NULL DEFAULT 0,
        PRIMARY KEY (id),
        KEY idx_ads_terms_import (import_id)
      ) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci
    `);
    await conn.execute(`
      CREATE TABLE IF NOT EXISTS ads_keywords (
        id INT NOT NULL AUTO_INCREMENT,
        import_id INT NOT NULL,
        keyword VARCHAR(255) NOT NULL,
        match_type VARCHAR(40) DEFAULT NULL,
        campaign VARCHAR(255) DEFAULT NULL,
        ad_group VARCHAR(255) DEFAULT NULL,
        status VARCHAR(60) DEFAULT NULL,
        quality_score INT DEFAULT NULL,
        max_cpc DOUBLE DEFAULT NULL,
        clicks INT NOT NULL DEFAULT 0,
        impressions INT NOT NULL DEFAULT 0,
        cost DOUBLE NOT NULL DEFAULT 0,
        conversions DOUBLE NOT NULL DEFAULT 0,
        conv_value DOUBLE NOT NULL DEFAULT 0,
        impr_share DOUBLE DEFAULT NULL,
        PRIMARY KEY (id),
        KEY idx_ads_kw_import (import_id)
      ) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci
    `);
    await conn.execute(`
      CREATE TABLE IF NOT EXISTS ads_campaign_names (
        campaign_id VARCHAR(40) NOT NULL,
        name VARCHAR(255) NOT NULL,
        PRIMARY KEY (campaign_id)
      ) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci
    `);
    await conn.execute(`
      CREATE TABLE IF NOT EXISTS ads_coach_tasks (
        task_key VARCHAR(191) NOT NULL,
        status VARCHAR(10) NOT NULL,
        title VARCHAR(500) DEFAULT NULL,
        updated_at DATETIME NOT NULL,
        PRIMARY KEY (task_key)
      ) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci
    `);
    await conn.execute(`
      CREATE TABLE IF NOT EXISTS ads_changelog (
        id INT NOT NULL AUTO_INCREMENT,
        day DATE NOT NULL,
        campaign VARCHAR(255) DEFAULT NULL,
        category VARCHAR(30) NOT NULL,
        note TEXT NOT NULL,
        learning TINYINT NOT NULL DEFAULT 0,
        created_at DATETIME NOT NULL,
        PRIMARY KEY (id)
      ) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci
    `);
    // Seed the decisions already taken in the account (from the ads notes), once.
    const [clCount] = await conn.query<any[]>(`SELECT COUNT(*) AS n FROM ads_changelog`);
    if (!Number(clCount?.[0]?.n)) {
      await conn.execute(`INSERT INTO ads_changelog (day, campaign, category, note, learning, created_at) VALUES
        ('2026-09-16', 'Oktoberfest 2026', 'campaign', 'Oktoberfest-Kampagne gestartet (12 €/Tag, DE+EN, bis 04.10.)', 0, NOW()),
        ('2026-09-25', 'DE', 'bidding', 'Ziel-CPA 12 € aktiviert', 1, NOW())`);
    }
    await conn.execute(`
      CREATE TABLE IF NOT EXISTS ads_offline_exports (
        id INT NOT NULL AUTO_INCREMENT,
        rows_count INT NOT NULL DEFAULT 0,
        value_sum DOUBLE NOT NULL DEFAULT 0,
        created_at DATETIME NOT NULL,
        PRIMARY KEY (id)
      ) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci
    `);
    await conn.execute(`
      CREATE TABLE IF NOT EXISTS ads_offline_exported (
        booking_id INT NOT NULL,
        export_id INT NOT NULL,
        PRIMARY KEY (booking_id)
      ) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci
    `);

    // Incoming internal links per page (from other sitemap pages) — orphan-page check
    try {
      await conn.execute(`ALTER TABLE seo_audit_pages ADD COLUMN inlinks INT DEFAULT NULL`);
    } catch (e: any) { if (!e.message?.includes('Duplicate column')) throw e; }
    await conn.execute(`
      CREATE TABLE IF NOT EXISTS seo_audit_issues (
        id INT NOT NULL AUTO_INCREMENT,
        issue_key CHAR(40) NOT NULL,
        url VARCHAR(700) NOT NULL,
        type VARCHAR(40) NOT NULL,
        severity VARCHAR(10) NOT NULL,
        detail VARCHAR(1000) DEFAULT NULL,
        first_seen DATETIME NOT NULL,
        last_seen DATETIME NOT NULL,
        resolved_at DATETIME DEFAULT NULL,
        PRIMARY KEY (id),
        UNIQUE KEY uq_seo_issue (issue_key)
      ) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci
    `);
    await conn.execute(`
      CREATE TABLE IF NOT EXISTS seo_audit_runs (
        id INT NOT NULL AUTO_INCREMENT,
        started_at DATETIME NOT NULL,
        finished_at DATETIME DEFAULT NULL,
        pages INT NOT NULL DEFAULT 0,
        errors INT NOT NULL DEFAULT 0,
        warnings INT NOT NULL DEFAULT 0,
        notices INT NOT NULL DEFAULT 0,
        score INT DEFAULT NULL,
        PRIMARY KEY (id)
      )
    `);
    await conn.execute(`
      CREATE TABLE IF NOT EXISTS seo_vitals (
        id INT NOT NULL AUTO_INCREMENT,
        url VARCHAR(700) NOT NULL,
        checked_at DATETIME NOT NULL,
        score INT DEFAULT NULL,
        lcp_ms INT DEFAULT NULL,
        cls DOUBLE DEFAULT NULL,
        tbt_ms INT DEFAULT NULL,
        fcp_ms INT DEFAULT NULL,
        field_lcp_ms INT DEFAULT NULL,
        field_inp_ms INT DEFAULT NULL,
        field_cls DOUBLE DEFAULT NULL,
        field_category VARCHAR(20) DEFAULT NULL,
        PRIMARY KEY (id),
        KEY idx_seo_vitals_url (url(191), checked_at)
      ) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci
    `);
    await conn.execute(`
      CREATE TABLE IF NOT EXISTS seo_tasks (
        task_key CHAR(40) NOT NULL,
        status VARCHAR(10) NOT NULL,
        title VARCHAR(500) DEFAULT NULL,
        updated_at DATETIME NOT NULL,
        PRIMARY KEY (task_key)
      ) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci
    `);

    // SEO cockpit (services/seo/providers, keywords, autopilot, overrides).
    // API keys of paid SEO services: AES-256-GCM, never sent back to the browser.
    await conn.execute(`
      CREATE TABLE IF NOT EXISTS seo_api_keys (
        provider VARCHAR(20) NOT NULL,
        secret TEXT NOT NULL,
        hint VARCHAR(12) NOT NULL DEFAULT '',
        enabled TINYINT(1) NOT NULL DEFAULT 1,
        monthly_cap_usd DECIMAL(8,2) NOT NULL DEFAULT 5,
        tested_at DATETIME DEFAULT NULL,
        test_ok TINYINT(1) DEFAULT NULL,
        test_message VARCHAR(300) DEFAULT NULL,
        updated_at DATETIME NOT NULL,
        PRIMARY KEY (provider)
      ) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci
    `);
    await conn.execute(`
      CREATE TABLE IF NOT EXISTS seo_api_usage (
        id INT AUTO_INCREMENT PRIMARY KEY,
        provider VARCHAR(20) NOT NULL,
        action VARCHAR(30) NOT NULL,
        units DECIMAL(12,2) NOT NULL DEFAULT 0,
        cost_usd DECIMAL(10,5) NOT NULL DEFAULT 0,
        ok TINYINT(1) NOT NULL DEFAULT 1,
        error VARCHAR(300) DEFAULT NULL,
        created_at DATETIME NOT NULL,
        KEY idx_seo_usage (provider, created_at)
      ) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci
    `);
    await conn.execute(`
      CREATE TABLE IF NOT EXISTS seo_config (
        k VARCHAR(40) NOT NULL PRIMARY KEY,
        v MEDIUMTEXT NOT NULL,
        updated_at DATETIME NOT NULL
      ) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci
    `);
    await conn.execute(`
      CREATE TABLE IF NOT EXISTS seo_keyword_metrics (
        keyword VARCHAR(190) NOT NULL PRIMARY KEY,
        volume INT DEFAULT NULL,
        cpc_usd DECIMAL(8,2) DEFAULT NULL,
        competition DECIMAL(5,2) DEFAULT NULL,
        difficulty INT DEFAULT NULL,
        trend TEXT DEFAULT NULL,
        provider VARCHAR(20) NOT NULL,
        updated_at DATETIME NOT NULL
      ) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci
    `);
    await conn.execute(`
      CREATE TABLE IF NOT EXISTS seo_serp (
        id INT AUTO_INCREMENT PRIMARY KEY,
        keyword VARCHAR(190) NOT NULL,
        provider VARCHAR(20) NOT NULL,
        checked_at DATETIME NOT NULL,
        depth INT NOT NULL DEFAULT 10,
        our_position INT DEFAULT NULL,
        our_url VARCHAR(700) DEFAULT NULL,
        features TEXT DEFAULT NULL,
        results MEDIUMTEXT NOT NULL,
        KEY idx_seo_serp_kw (keyword, checked_at)
      ) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci
    `);
    await conn.execute(`
      CREATE TABLE IF NOT EXISTS seo_ref_domains (
        domain VARCHAR(190) NOT NULL PRIMARY KEY,
        rank_score INT DEFAULT NULL,
        backlinks INT DEFAULT NULL,
        provider VARCHAR(20) NOT NULL,
        first_seen DATETIME NOT NULL,
        last_seen DATETIME NOT NULL,
        lost_at DATETIME DEFAULT NULL
      ) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci
    `);
    // Title / description per page, set in the admin or by the autopilot; the page keeps its
    // built-in text when there is no active row.
    await conn.execute(`
      CREATE TABLE IF NOT EXISTS seo_overrides (
        path VARCHAR(190) NOT NULL PRIMARY KEY,
        title VARCHAR(200) DEFAULT NULL,
        description VARCHAR(400) DEFAULT NULL,
        active TINYINT(1) NOT NULL DEFAULT 1,
        action_id INT DEFAULT NULL,
        updated_at DATETIME NOT NULL
      ) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci
    `);
    // Everything the autopilot proposes or does (and manual changes made in the tab).
    await conn.execute(`
      CREATE TABLE IF NOT EXISTS seo_actions (
        id INT AUTO_INCREMENT PRIMARY KEY,
        dedupe_key CHAR(40) NOT NULL,
        rule VARCHAR(30) NOT NULL,
        kind VARCHAR(30) NOT NULL,
        target VARCHAR(500) NOT NULL DEFAULT '',
        title VARCHAR(300) NOT NULL,
        reason TEXT DEFAULT NULL,
        payload MEDIUMTEXT DEFAULT NULL,
        before_state TEXT DEFAULT NULL,
        status VARCHAR(12) NOT NULL DEFAULT 'proposed',
        source VARCHAR(10) NOT NULL DEFAULT 'autopilot',
        error VARCHAR(400) DEFAULT NULL,
        created_at DATETIME NOT NULL,
        decided_at DATETIME DEFAULT NULL,
        reverted_at DATETIME DEFAULT NULL,
        KEY idx_seo_actions_status (status, created_at),
        KEY idx_seo_actions_key (dedupe_key)
      ) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci
    `);

    // SEO: what an audit remembers about a page (services/seo/audit.ts) — text fingerprint, links in the
    // main text, share of text that is only on this page, date of the last real change (sitemap lastmod).
    for (const col of ['h1 VARCHAR(300) DEFAULT NULL', 'text_hash CHAR(40) DEFAULT NULL', 'outlinks MEDIUMTEXT DEFAULT NULL', 'unique_share DECIMAL(5,1) DEFAULT NULL', 'content_changed_at DATETIME DEFAULT NULL']) {
      try { await conn.execute(`ALTER TABLE seo_audit_pages ADD COLUMN ${col}`); } catch (e: any) { if (!e.message?.includes('Duplicate column')) throw e; }
    }
    await conn.execute(`
      CREATE TABLE IF NOT EXISTS seo_page_changes (
        id INT AUTO_INCREMENT PRIMARY KEY,
        path VARCHAR(190) NOT NULL,
        changed_at DATETIME NOT NULL,
        changes TEXT NOT NULL,
        KEY idx_seo_changes_path (path, changed_at)
      ) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci
    `);
    // Changes the admin makes to a page without a deploy (services/seo/extras.ts):
    // kind 'hidden' = not in Google, 'section' = extra heading + text at the end of the page.
    await conn.execute(`
      CREATE TABLE IF NOT EXISTS seo_page_extras (
        path VARCHAR(190) NOT NULL,
        kind VARCHAR(10) NOT NULL,
        payload TEXT NOT NULL,
        action_id INT DEFAULT NULL,
        updated_at DATETIME NOT NULL,
        PRIMARY KEY (path, kind)
      ) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci
    `);
    await conn.execute(`
      CREATE TABLE IF NOT EXISTS seo_page_links (
        from_path VARCHAR(190) NOT NULL,
        to_path VARCHAR(190) NOT NULL,
        label VARCHAR(90) NOT NULL,
        action_id INT DEFAULT NULL,
        created_at DATETIME NOT NULL,
        PRIMARY KEY (from_path, to_path)
      ) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci
    `);
    await conn.execute(`
      CREATE TABLE IF NOT EXISTS seo_redirects (
        from_path VARCHAR(190) NOT NULL PRIMARY KEY,
        to_path VARCHAR(190) NOT NULL,
        hits INT NOT NULL DEFAULT 0,
        last_hit DATETIME DEFAULT NULL,
        action_id INT DEFAULT NULL,
        created_at DATETIME NOT NULL
      ) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci
    `);
    // Addresses somebody asked for that do not exist. No IP, no visitor id: only the address and counters.
    await conn.execute(`
      CREATE TABLE IF NOT EXISTS seo_not_found (
        path VARCHAR(190) NOT NULL PRIMARY KEY,
        visitors INT NOT NULL DEFAULT 0,
        engines INT NOT NULL DEFAULT 0,
        referrer VARCHAR(200) DEFAULT NULL,
        first_seen DATETIME NOT NULL,
        last_seen DATETIME NOT NULL,
        ignored TINYINT(1) NOT NULL DEFAULT 0
      ) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci
    `);

    // Rides from the operator's Google Calendar, mirrored for the statistics
    // (services/calendarRides.ts). kind tells whether an event is a ride of its own or
    // just the calendar copy of a booking / an imported booking / cancelled.
    // Leerfahrt-Rabatt: Adress-Koordinaten einmal geokodieren (services/leerfahrt.ts)
    await conn.execute(`
      CREATE TABLE IF NOT EXISTS geo_cache (
        addr_key CHAR(40) NOT NULL,
        address VARCHAR(500) NOT NULL,
        lat DOUBLE DEFAULT NULL,
        lng DOUBLE DEFAULT NULL,
        created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
        PRIMARY KEY (addr_key)
      ) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci
    `);
    // Fahrstrecke je Adresspaar (Google Distance Matrix), dauerhaft — für Kraftstoffkosten der
    // Kalender-Fahrten in der Statistik; km NULL = Google kannte die Strecke nicht.
    await conn.execute(`
      CREATE TABLE IF NOT EXISTS distance_cache (
        pair_key CHAR(40) NOT NULL,
        km DOUBLE DEFAULT NULL,
        created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
        PRIMARY KEY (pair_key)
      ) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci
    `);
    // Fahrzeit dazu (Fahrzeugbelegung, services/driveTimes.ts); NULL = noch nicht abgefragt
    try { await conn.execute(`ALTER TABLE distance_cache ADD COLUMN minutes INT DEFAULT NULL`); } catch { /* exists */ }
    // Dispo-Tab: vom Admin festgelegte Fahrten; lane 0… = Wagen, −2 = Partner. Ohne Zeile plant das System.
    await conn.execute(`
      CREATE TABLE IF NOT EXISTS dispo_plan (
        ride_key VARCHAR(60) NOT NULL,
        ride_date CHAR(10) NOT NULL,
        lane INT NOT NULL,
        updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        PRIMARY KEY (ride_key),
        KEY idx_dispo_date (ride_date)
      ) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci
    `);
    // Fahrer, der beim Festlegen im Kalender stand; steht dort inzwischen ein anderer, gilt wieder der Kalender
    try { await conn.execute(`ALTER TABLE dispo_plan ADD COLUMN driver VARCHAR(120) NOT NULL DEFAULT ''`); } catch { /* exists */ }
    // Hat der Dispo-Tab den Fahrer in den Kalender geschrieben: wer vorher dort stand ('' = niemand), für „Geri al“
    try { await conn.execute(`ALTER TABLE dispo_plan ADD COLUMN was VARCHAR(120) DEFAULT NULL`); } catch { /* exists */ }
    // Dispo-Tab: Antwort des Gasts auf eine andere Abholzeit (Minuten ab 00:00); to_min = from_min heißt abgelehnt
    await conn.execute(`
      CREATE TABLE IF NOT EXISTS dispo_shift (
        ride_key VARCHAR(60) NOT NULL,
        ride_date CHAR(10) NOT NULL,
        from_min INT NOT NULL,
        to_min INT NOT NULL,
        updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        PRIMARY KEY (ride_key),
        KEY idx_dispo_shift_date (ride_date)
      ) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci
    `);
    // 1 = Zusage gilt nur im Dispo-Plan, Buchung und Kalender stehen noch auf from_min
    try { await conn.execute(`ALTER TABLE dispo_shift ADD COLUMN only_dispo TINYINT NOT NULL DEFAULT 0`); } catch { /* exists */ }
    // Dispo-Tab: Fahrzeit mit Verkehrsprognose je Strecke und Abfahrt (Unix-Sekunden, Viertelstunde), services/trafficTimes.ts
    await conn.execute(`
      CREATE TABLE IF NOT EXISTS traffic_cache (
        pair_key CHAR(40) NOT NULL,
        departs INT UNSIGNED NOT NULL,
        minutes INT DEFAULT NULL,
        asks INT NOT NULL DEFAULT 1,
        asked_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
        PRIMARY KEY (pair_key, departs),
        KEY idx_traffic_asked (asked_at)
      ) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci
    `);
    // 0 = bis 23.12.2026 für schlechten Verkehr gefragt, wird nicht mehr benutzt (zählt aber für das Monatslimit)
    try { await conn.execute(`ALTER TABLE traffic_cache ADD COLUMN usual TINYINT(1) NOT NULL DEFAULT 0`); } catch { /* exists */ }
    // Landung in München je Flug und Tag (Ortszeit HH:MM), damit jeder Flug nur einmal abgefragt wird; NULL = nicht gefunden
    await conn.execute(`
      CREATE TABLE IF NOT EXISTS flight_landings (
        flight VARCHAR(8) NOT NULL,
        flight_date CHAR(10) NOT NULL,
        landing CHAR(5) DEFAULT NULL,
        airport CHAR(3) DEFAULT NULL,
        country CHAR(2) DEFAULT NULL,
        label VARCHAR(160) DEFAULT NULL,
        tries TINYINT NOT NULL DEFAULT 1,
        asked_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
        PRIMARY KEY (flight, flight_date)
      ) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci
    `);
    // Volle Wunschzeit auf /ergebnisse und was dem Gast angeboten wurde (services/slotOffer.ts); wanted/offered = Minute des Tages
    await conn.execute(`
      CREATE TABLE IF NOT EXISTS slot_offers (
        id INT NOT NULL AUTO_INCREMENT,
        visitor_id VARCHAR(64) NOT NULL,
        ride_date CHAR(10) NOT NULL,
        leg VARCHAR(4) NOT NULL,
        wanted SMALLINT NOT NULL,
        offered SMALLINT DEFAULT NULL,
        shown TINYINT(1) NOT NULL DEFAULT 0,
        answer VARCHAR(5) DEFAULT NULL,
        booking_id INT DEFAULT NULL,
        created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
        PRIMARY KEY (id),
        UNIQUE KEY uniq_wish (visitor_id, ride_date, leg, wanted),
        KEY idx_created (created_at)
      ) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci
    `);
    await conn.execute(`DELETE FROM slot_offers WHERE created_at < NOW() - INTERVAL 180 DAY`);
    // Dashboard „Handlungsbedarf“: vom Admin ausgeblendete Einträge (nur die Liste, die Buchung bleibt unverändert)
    await conn.execute(`
      CREATE TABLE IF NOT EXISTS attention_dismissed (
        item_key VARCHAR(190) NOT NULL,
        label VARCHAR(255) DEFAULT NULL,
        created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
        PRIMARY KEY (item_key),
        KEY idx_created (created_at)
      ) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci
    `);
    await conn.execute(`
      CREATE TABLE IF NOT EXISTS calendar_rides (
        uid VARCHAR(255) NOT NULL,
        ride_time CHAR(16) NOT NULL,
        kind VARCHAR(16) NOT NULL,
        booking_id INT DEFAULT NULL,
        price DECIMAL(10,2) DEFAULT NULL,
        pickup_address TEXT,
        dropoff_address TEXT,
        summary TEXT,
        location TEXT,
        synced_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
        PRIMARY KEY (uid, ride_time),
        KEY idx_calendar_rides_time (ride_time),
        KEY idx_calendar_rides_kind (kind, ride_time)
      ) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci
    `);
    // When the entry was made in the calendar (Google's "created", Berlin wall clock): the
    // daily summary and dashboard count a calendar ride on the day it was taken, not driven.
    try { await conn.execute(`ALTER TABLE calendar_rides ADD COLUMN entered_at CHAR(16) DEFAULT NULL`); } catch { /* exists */ }
    try { await conn.execute(`ALTER TABLE calendar_rides ADD INDEX idx_calendar_rides_entered (kind, entered_at)`); } catch { /* exists */ }
    // Fahrgast aus der Terminbeschreibung (calendarInvoice extractGuest) — für den Social-Proof-Toast
    try { await conn.execute(`ALTER TABLE calendar_rides ADD COLUMN guest_name VARCHAR(190) DEFAULT NULL`); } catch { /* exists */ }
    // 1 = price wurde mit dem Website-Tarif geschätzt (Termin nannte keinen Preis) — services/calendarPriceEstimate.ts
    try { await conn.execute(`ALTER TABLE calendar_rides ADD COLUMN price_estimated TINYINT(1) NOT NULL DEFAULT 0`); } catch { /* exists */ }
    // „Uns bleibt“: Fahrer einer Web-Buchung aus dem „Ort“ ihrer Kalenderkopie (admin-dashboard COST_JOINS)
    try { await conn.execute(`ALTER TABLE calendar_rides ADD INDEX idx_calendar_rides_booking (booking_id)`); } catch { /* exists */ }

    // Admin alert feed for the tracking lifecycle (sound in the open admin panel + e-mail).
    await conn.execute(`
      CREATE TABLE IF NOT EXISTS tracking_events (
        id INT NOT NULL AUTO_INCREMENT,
        booking_id INT NOT NULL,
        booking_number VARCHAR(40) NOT NULL,
        driver_id INT DEFAULT NULL,
        kind VARCHAR(20) NOT NULL,
        detail VARCHAR(255) DEFAULT NULL,
        created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
        PRIMARY KEY (id),
        INDEX idx_created (created_at)
      )
    `);

    await conn.execute(`
      CREATE TABLE IF NOT EXISTS admin_users (
        id INT NOT NULL AUTO_INCREMENT,
        username VARCHAR(100) UNIQUE NOT NULL,
        password_hash TEXT NOT NULL,
        created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
        PRIMARY KEY (id)
      )
    `);

    // Migration: admin account security columns.
    // token_version invalidates every issued JWT when the password changes,
    // so a stolen session cannot survive a password reset.
    for (const ddl of [
      `ALTER TABLE admin_users ADD COLUMN token_version INT NOT NULL DEFAULT 0`,
      `ALTER TABLE admin_users ADD COLUMN password_changed_at DATETIME DEFAULT NULL`,
      `ALTER TABLE admin_users ADD COLUMN last_login_at DATETIME DEFAULT NULL`,
      `ALTER TABLE admin_users ADD COLUMN last_login_ip VARCHAR(64) DEFAULT NULL`,
      // Admin 2FA (TOTP). Secrets are AES-GCM encrypted (services/adminTotp.ts);
      // totp_last_step blocks replaying a code, recovery hashes are bcrypt (JSON array).
      `ALTER TABLE admin_users ADD COLUMN totp_enabled TINYINT(1) NOT NULL DEFAULT 0`,
      `ALTER TABLE admin_users ADD COLUMN totp_secret_enc TEXT DEFAULT NULL`,
      `ALTER TABLE admin_users ADD COLUMN totp_pending_enc TEXT DEFAULT NULL`,
      `ALTER TABLE admin_users ADD COLUMN totp_last_step BIGINT DEFAULT NULL`,
      `ALTER TABLE admin_users ADD COLUMN totp_recovery_hashes TEXT DEFAULT NULL`,
      `ALTER TABLE admin_users ADD COLUMN totp_enabled_at DATETIME DEFAULT NULL`,
    ]) {
      try { await conn.execute(ddl); }
      catch (e: any) { if (!e.message?.includes('Duplicate column')) throw e; }
    }

    // ── B2B Firmenkundenportal ──────────────────────────────────────────
    await conn.execute(`
      CREATE TABLE IF NOT EXISTS companies (
        id INT NOT NULL AUTO_INCREMENT,
        company_name VARCHAR(200) NOT NULL,
        contact_name VARCHAR(200) NOT NULL,
        email VARCHAR(200) NOT NULL,
        phone VARCHAR(50) NOT NULL,
        address TEXT NOT NULL,
        ust_idnr VARCHAR(50) DEFAULT NULL,
        message TEXT,
        discount_percent DOUBLE NOT NULL DEFAULT 0,
        allowed_payment_methods VARCHAR(50) NOT NULL DEFAULT 'cash,card',
        pg_discount_override TINYINT(1) NOT NULL DEFAULT 0,
        discount_kombinierbar TINYINT(1) NOT NULL DEFAULT 0,
        payment_term_days INT NOT NULL DEFAULT 7,
        status VARCHAR(20) NOT NULL DEFAULT 'pending',
        created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
        PRIMARY KEY (id)
      )
    `);

    await conn.execute(`
      CREATE TABLE IF NOT EXISTS company_users (
        id INT NOT NULL AUTO_INCREMENT,
        company_id INT NOT NULL,
        email VARCHAR(200) UNIQUE NOT NULL,
        password_hash VARCHAR(100) NOT NULL,
        name VARCHAR(200) NOT NULL,
        role VARCHAR(20) NOT NULL DEFAULT 'member',
        must_change_password TINYINT(1) NOT NULL DEFAULT 1,
        last_login_at DATETIME DEFAULT NULL,
        created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
        PRIMARY KEY (id),
        KEY idx_cu_company (company_id)
      )
    `);

    await conn.execute(`
      CREATE TABLE IF NOT EXISTS company_invoices (
        id INT NOT NULL AUTO_INCREMENT,
        company_id INT NOT NULL,
        invoice_number VARCHAR(50) UNIQUE NOT NULL,
        period_month VARCHAR(7) NOT NULL,
        mwst_satz INT NOT NULL DEFAULT 7,
        booking_ids TEXT NOT NULL,
        total DOUBLE NOT NULL,
        due_date DATE DEFAULT NULL,
        reminder_level TINYINT NOT NULL DEFAULT 0,
        reminder_sent_at DATETIME DEFAULT NULL,
        mahngebuehr DOUBLE NOT NULL DEFAULT 0,
        status VARCHAR(20) NOT NULL DEFAULT 'sent',
        created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
        PRIMARY KEY (id),
        UNIQUE KEY uq_ci_period (company_id, period_month)
      )
    `);

    await conn.execute(`
      CREATE TABLE IF NOT EXISTS company_favorites (
        id INT NOT NULL AUTO_INCREMENT,
        company_id INT NOT NULL,
        label VARCHAR(200) NOT NULL,
        pickup_address TEXT NOT NULL,
        dropoff_address TEXT NOT NULL,
        vehicle_type VARCHAR(20) NOT NULL DEFAULT 'kombi',
        created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
        PRIMARY KEY (id),
        KEY idx_cf_company (company_id)
      )
    `);

    // Migration: B2B columns on bookings
    const bookingB2bCols = [
      `ALTER TABLE bookings ADD COLUMN company_id INT DEFAULT NULL`,
      `ALTER TABLE bookings ADD COLUMN company_user_id INT DEFAULT NULL`,
      `ALTER TABLE bookings ADD COLUMN rechnung_number VARCHAR(50) DEFAULT NULL`,
      `ALTER TABLE bookings ADD COLUMN cost_center VARCHAR(100) DEFAULT NULL`,
    ];
    for (const stmt of bookingB2bCols) {
      try { await conn.execute(stmt); }
      catch (e: any) { if (!e.message?.includes('Duplicate column')) throw e; }
    }
    // ────────────────────────────────────────────────────────────────────

    // Migration: customer-requested invoice (Rechnung). The customer opts in on
    // /buchen and supplies their own billing address; autoRechnungJob mails the
    // invoice once the ride is over. The rechnung_* render params are stored so the
    // exact same PDF can be reproduced later (Datum/Zahlungsziel would otherwise be
    // recomputed from "now" — see generateRechnungPdf's invoice_date).
    const bookingRechnungCols = [
      `ALTER TABLE bookings ADD COLUMN rechnung_required TINYINT(1) NOT NULL DEFAULT 0`,
      `ALTER TABLE bookings ADD COLUMN rechnung_adresse TEXT DEFAULT NULL`,
      `ALTER TABLE bookings ADD COLUMN rechnung_sent_at DATETIME DEFAULT NULL`,
      `ALTER TABLE bookings ADD COLUMN rechnung_mwst INT DEFAULT NULL`,
      `ALTER TABLE bookings ADD COLUMN rechnung_sprache VARCHAR(5) DEFAULT NULL`,
      `ALTER TABLE bookings ADD COLUMN rechnung_zahlungsart VARCHAR(20) DEFAULT NULL`,
      `ALTER TABLE bookings ADD COLUMN rechnung_attempts INT NOT NULL DEFAULT 0`,
      `ALTER TABLE bookings ADD COLUMN rechnung_error TEXT DEFAULT NULL`,
      // Gross amount printed on the sent invoice — the Stornorechnung reverses exactly
      // this, even if bookings.price is edited later.
      `ALTER TABLE bookings ADD COLUMN rechnung_amount DECIMAL(10,2) DEFAULT NULL`,
      // Admin cancellation: preset reason (services/cancelReasons.ts) + note shown to the customer
      `ALTER TABLE bookings ADD COLUMN cancel_reason VARCHAR(30) DEFAULT NULL`,
      `ALTER TABLE bookings ADD COLUMN cancel_note TEXT DEFAULT NULL`,
      `ALTER TABLE bookings ADD COLUMN cancelled_at DATETIME DEFAULT NULL`,
      // When the binding "Buchung bestätigt" mail went out (services/bookingConfirmed.ts)
      `ALTER TABLE bookings ADD COLUMN confirmed_email_sent_at DATETIME DEFAULT NULL`,
      // "Buchung eingegangen" mail opened (open pixel, routes/mail-open.ts — System toggle)
      `ALTER TABLE bookings ADD COLUMN mail_opened_at DATETIME DEFAULT NULL`,
      `ALTER TABLE bookings ADD COLUMN mail_open_count INT NOT NULL DEFAULT 0`,
      `ALTER TABLE bookings ADD COLUMN mail_open_client VARCHAR(40) DEFAULT NULL`,
      `ALTER TABLE bookings ADD COLUMN cancel_mail_opened_at DATETIME DEFAULT NULL`,
      `ALTER TABLE bookings ADD COLUMN cancel_mail_open_client VARCHAR(40) DEFAULT NULL`,
      // Hits from mail security scanners (routes/mail-open.ts isScan) — counted, never reported
      `ALTER TABLE bookings ADD COLUMN mail_scan_count INT NOT NULL DEFAULT 0`,
      `ALTER TABLE bookings ADD COLUMN cancel_mail_scan_count INT NOT NULL DEFAULT 0`,
    ];
    for (const stmt of bookingRechnungCols) {
      try { await conn.execute(stmt); }
      catch (e: any) { if (!e.message?.includes('Duplicate column')) throw e; }
    }
    // ── Stornorechnungen (GoBD): an issued invoice is never deleted or renumbered; it is
    // cancelled by a separate document with its own gapless number (ST-YYYY-NNNN) that
    // carries a snapshot of the original. number_sequences holds the counters.
    await conn.execute(`
      CREATE TABLE IF NOT EXISTS number_sequences (
        name VARCHAR(50) NOT NULL,
        value INT NOT NULL DEFAULT 0,
        PRIMARY KEY (name)
      )
    `);
    await conn.execute(`
      CREATE TABLE IF NOT EXISTS invoice_cancellations (
        id INT NOT NULL AUTO_INCREMENT,
        storno_number VARCHAR(30) NOT NULL,
        kind VARCHAR(10) NOT NULL,
        booking_id INT DEFAULT NULL,
        company_invoice_id INT DEFAULT NULL,
        original_number VARCHAR(50) NOT NULL,
        original_date DATETIME DEFAULT NULL,
        amount DECIMAL(10,2) NOT NULL,
        lang VARCHAR(5) NOT NULL DEFAULT 'de',
        lines_json TEXT NOT NULL,
        recipient_json TEXT NOT NULL,
        reason TEXT DEFAULT NULL,
        sent_to VARCHAR(200) DEFAULT NULL,
        sent_at DATETIME DEFAULT NULL,
        send_error TEXT DEFAULT NULL,
        created_by VARCHAR(100) DEFAULT NULL,
        created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
        PRIMARY KEY (id),
        UNIQUE KEY uq_storno_number (storno_number),
        KEY idx_storno_booking (booking_id),
        KEY idx_storno_company_invoice (company_invoice_id)
      )
    `);
    // Only a collected card payment makes the Stornorechnung a "Gutschrift" (services/storno.ts).
    try {
      await conn.execute(`ALTER TABLE invoice_cancellations ADD COLUMN is_credit TINYINT(1) DEFAULT NULL AFTER reason`);
    } catch (e: any) { if (!e.message?.includes('Duplicate column')) throw e; }

    // Index for the auto-invoice cron's candidate scan (runs every minute).
    try {
      await conn.execute(`ALTER TABLE bookings ADD INDEX idx_rechnung_pending (rechnung_required, rechnung_number)`);
    } catch (e: any) { if (!e.message?.includes('Duplicate key name')) throw e; }
    // ────────────────────────────────────────────────────────────────────

    // Migration: Überweisung (bank transfer) + Proforma-Rechnung.
    // payment_method was VARCHAR(10) — 'ueberweisung' is 12 chars and would be rejected,
    // so widen it before the admin UI can store the new value.
    try {
      await conn.execute(`ALTER TABLE bookings MODIFY COLUMN payment_method VARCHAR(20) NOT NULL DEFAULT 'cash'`);
    } catch (e: any) { if (!e.message?.includes("Unknown column")) throw e; }

    // The proforma is deliberately kept in its own columns and its own number series
    // (PRO-…): it is NOT an invoice under §14 UStG, so it must not consume a slot in the
    // gapless WEB-… sequence, and writing rechnung_number here would make autoRechnungJob
    // treat the ride as already invoiced and never send the real invoice.
    // ueberweisung_paid_at is set by the admin when the transfer lands; the real invoice
    // then prints "Bereits per Überweisung bezahlt" instead of Zahlungsziel + IBAN.
    const bookingProformaCols = [
      `ALTER TABLE bookings ADD COLUMN proforma_number VARCHAR(50) DEFAULT NULL`,
      `ALTER TABLE bookings ADD COLUMN proforma_sent_at DATETIME DEFAULT NULL`,
      `ALTER TABLE bookings ADD COLUMN proforma_adresse TEXT DEFAULT NULL`,
      `ALTER TABLE bookings ADD COLUMN ueberweisung_paid_at DATETIME DEFAULT NULL`,
    ];
    for (const stmt of bookingProformaCols) {
      try { await conn.execute(stmt); }
      catch (e: any) { if (!e.message?.includes('Duplicate column')) throw e; }
    }
    // ────────────────────────────────────────────────────────────────────

    // Migration: company card-on-file (Stripe) columns
    const companyCardCols = [
      `ALTER TABLE companies ADD COLUMN stripe_customer_id VARCHAR(100) DEFAULT NULL`,
      `ALTER TABLE companies ADD COLUMN stripe_payment_method_id VARCHAR(100) DEFAULT NULL`,
      `ALTER TABLE companies ADD COLUMN card_brand VARCHAR(20) DEFAULT NULL`,
      `ALTER TABLE companies ADD COLUMN card_last4 VARCHAR(4) DEFAULT NULL`,
      `ALTER TABLE companies ADD COLUMN card_exp_month INT DEFAULT NULL`,
      `ALTER TABLE companies ADD COLUMN card_exp_year INT DEFAULT NULL`,
      `ALTER TABLE companies ADD COLUMN charge_mode VARCHAR(20) NOT NULL DEFAULT 'manual'`,
    ];
    for (const stmt of companyCardCols) {
      try { await conn.execute(stmt); }
      catch (e: any) { if (!e.message?.includes('Duplicate column')) throw e; }
    }

    // Migration: booking charge status (for company card-on-file charges)
    const bookingChargeCols = [
      `ALTER TABLE bookings ADD COLUMN charge_status VARCHAR(20) DEFAULT NULL`,
      `ALTER TABLE bookings ADD COLUMN charge_error TEXT DEFAULT NULL`,
    ];
    for (const stmt of bookingChargeCols) {
      try { await conn.execute(stmt); }
      catch (e: any) { if (!e.message?.includes('Duplicate column')) throw e; }
    }

    // Migration: regular-customer card-on-file (Stripe) columns on bookings — mirrors
    // the companies Stripe columns above, but scoped per-booking since anonymous/walk-up
    // customers have no persistent account to attach a reusable card to.
    const bookingStripeCardCols = [
      `ALTER TABLE bookings ADD COLUMN stripe_customer_id VARCHAR(100) DEFAULT NULL`,
      `ALTER TABLE bookings ADD COLUMN stripe_payment_method_id VARCHAR(100) DEFAULT NULL`,
      `ALTER TABLE bookings ADD COLUMN card_brand VARCHAR(20) DEFAULT NULL`,
      `ALTER TABLE bookings ADD COLUMN card_last4 VARCHAR(4) DEFAULT NULL`,
      `ALTER TABLE bookings ADD COLUMN card_exp_month INT DEFAULT NULL`,
      `ALTER TABLE bookings ADD COLUMN card_exp_year INT DEFAULT NULL`,
    ];
    for (const stmt of bookingStripeCardCols) {
      try { await conn.execute(stmt); }
      catch (e: any) { if (!e.message?.includes('Duplicate column')) throw e; }
    }
    // ────────────────────────────────────────────────────────────────────

    // Migration: Google-Kalender-Import columns (Sammelrechnung für Telefon/E-Mail-Fahrten)
    const bookingCalendarCols = [
      `ALTER TABLE bookings ADD COLUMN source VARCHAR(20) DEFAULT NULL`,
      `ALTER TABLE bookings ADD COLUMN calendar_event_uid VARCHAR(191) DEFAULT NULL`,
      `ALTER TABLE bookings ADD COLUMN imported_at DATETIME DEFAULT NULL`,
    ];
    for (const stmt of bookingCalendarCols) {
      try { await conn.execute(stmt); }
      catch (e: any) { if (!e.message?.includes('Duplicate column')) throw e; }
    }
    try {
      await conn.execute(`CREATE UNIQUE INDEX idx_bookings_cal_uid ON bookings (calendar_event_uid)`);
    } catch (e: any) { if (!e.message?.includes('Duplicate key name')) throw e; }
    // Automatisch aus dem Google Kalender angelegte Buchungen (services/calendarAutoBooking.ts):
    // calendar_auto = 1, calendar_locked = 1 sobald der Admin Fahrtdaten ändert (Kalender überschreibt dann nichts mehr),
    // calendar_hash = Stand des Termins bei der letzten Übernahme, calendar_info = Titel · Ort (nur intern).
    for (const stmt of [
      `ALTER TABLE bookings ADD COLUMN calendar_auto TINYINT(1) NOT NULL DEFAULT 0`,
      `ALTER TABLE bookings ADD COLUMN calendar_locked TINYINT(1) NOT NULL DEFAULT 0`,
      `ALTER TABLE bookings ADD COLUMN calendar_hash VARCHAR(64) DEFAULT NULL`,
      `ALTER TABLE bookings ADD COLUMN calendar_info TEXT DEFAULT NULL`,
      // Hin & Rück in zwei Terminen: UID des Rückfahrt-Termins
      `ALTER TABLE bookings ADD COLUMN calendar_return_uid VARCHAR(191) DEFAULT NULL`,
      // Kein Preis im Termin → mit dem Website-Tarif geschätzt (Anzeige „~ geschätzt“)
      `ALTER TABLE bookings ADD COLUMN calendar_price_estimated TINYINT(1) NOT NULL DEFAULT 0`,
    ]) {
      try { await conn.execute(stmt); }
      catch (e: any) { if (!e.message?.includes('Duplicate column')) throw e; }
    }
    try {
      await conn.execute(`CREATE UNIQUE INDEX idx_bookings_cal_return_uid ON bookings (calendar_return_uid)`);
    } catch (e: any) { if (!e.message?.includes('Duplicate key name')) throw e; }

    // Live-visitors dashboard now runs several correlated subqueries against
    // bookings.visitor_id per request (tracking.ts) — this column had no index.
    try {
      await conn.execute(`ALTER TABLE bookings ADD INDEX idx_visitor_id (visitor_id)`);
    } catch (e: any) { if (!e.message?.includes('Duplicate key name')) throw e; }

    // Migration: session_id ties a booking back to the exact visitor_sessions row
    // it was created from (tracking.ts). Together with the pre-existing `source`
    // column (currently only written by the calendar importer — 'calendar'), this
    // lets the admin funnel count real web conversions instead of every booking
    // regardless of where it came from (admin panel, B2B portal, calendar import).
    try {
      await conn.execute(`ALTER TABLE bookings ADD COLUMN session_id VARCHAR(64) DEFAULT NULL`);
    } catch (e: any) { if (!e.message?.includes('Duplicate column')) throw e; }
    try {
      await conn.execute(`ALTER TABLE bookings ADD INDEX idx_session_id (session_id)`);
    } catch (e: any) { if (!e.message?.includes('Duplicate key name')) throw e; }
    try {
      await conn.execute(`ALTER TABLE bookings ADD INDEX idx_source_created (source, created_at)`);
    } catch (e: any) { if (!e.message?.includes('Duplicate key name')) throw e; }

    // Migration: A/B attribution. Recomputed server-side from visitor_id at booking time
    // (backend/src/utils/experiments.ts) — never trusted from the client. Lets uplift be
    // measured per variant by joining bookings to this column instead of visitor_sessions,
    // which can be pruned independently.
    try {
      await conn.execute(`ALTER TABLE bookings ADD COLUMN experiment_variant VARCHAR(80) DEFAULT NULL`);
    } catch (e: any) { if (!e.message?.includes('Duplicate column')) throw e; }

    // Migration: Herkunftsseite der Buchung. 'fmt' = flughafen-muenchen-taxi.de (dessen Backend
    // setzt das Notiz-Kennzeichen "[flughafen-muenchen-taxi.de]"); NULL = diese Seite.
    // Steuert das Erscheinungsbild der Kundenmails (services/mailBrand.ts).
    try {
      await conn.execute(`ALTER TABLE bookings ADD COLUMN site VARCHAR(10) DEFAULT NULL`);
      await conn.execute(
        `UPDATE bookings SET site = 'fmt' WHERE site IS NULL AND notes LIKE '[flughafen-muenchen-taxi.de]%'`);
    } catch (e: any) { if (!e.message?.includes('Duplicate column')) throw e; }

    // Alias-Zuordnung: Kalender-Eventtext → Firma (z.B. "BMW" → company 3)
    await conn.execute(`
      CREATE TABLE IF NOT EXISTS company_aliases (
        id INT NOT NULL AUTO_INCREMENT,
        company_id INT NOT NULL,
        alias VARCHAR(191) NOT NULL,
        created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
        PRIMARY KEY (id),
        UNIQUE KEY uq_ca_alias (alias),
        KEY idx_ca_company (company_id)
      )
    `);
    // ────────────────────────────────────────────────────────────────────

    // Migration: manueller Rechnungsversand (E-Mail-Icon → grün nach erfolgreichem Senden)
    try {
      await conn.execute(`ALTER TABLE company_invoices ADD COLUMN manual_sent_at DATETIME DEFAULT NULL`);
    } catch (e: any) { if (!e.message?.includes('Duplicate column')) throw e; }

    // Migration: Standard-Zahlungsziel für NEU angelegte Firmen auf 7 Tage (statt 14).
    // Bestehende Firmen behalten ihr aktuelles payment_term_days — wird hier NICHT rückwirkend geändert.
    try {
      await conn.execute(`ALTER TABLE companies MODIFY COLUMN payment_term_days INT NOT NULL DEFAULT 7`);
    } catch (e: any) { console.error('payment_term_days default migration failed:', e.message); }

    // Migration: Projektname pro Rechnung (z.B. "Projekt: Herzklang 2" bei JewelLabs) — optional, unter der Adresse auf der Rechnung
    try {
      await conn.execute(`ALTER TABLE company_invoices ADD COLUMN project_name VARCHAR(255) DEFAULT NULL`);
    } catch (e: any) { if (!e.message?.includes('Duplicate column')) throw e; }

    // ─── Kalender-Rechnungen (Eingangskorb im Kalender-Tab) ─────────────
    // Rechnungs-E-Mail des Kunden, zuletzt beim Versand benutzt. companies.email bleibt
    // bewusst die eigene Adresse (keine automatischen Mails an Kalender-Kunden).
    try {
      await conn.execute(`ALTER TABLE companies ADD COLUMN invoice_email VARCHAR(200) DEFAULT NULL`);
    } catch (e: any) { if (!e.message?.includes('Duplicate column')) throw e; }
    // Nachtragsrechnung: eine Fahrt, die erst nach der Monatsrechnung eingetragen wurde,
    // bekommt eine zweite Rechnung (SR-202607-6-2). Dafür darf es mehrere Rechnungen je
    // Firma und Monat geben; die Rechnungsnummer selbst bleibt UNIQUE.
    try {
      await conn.execute(`ALTER TABLE company_invoices ADD INDEX idx_ci_company_period (company_id, period_month)`);
    } catch (e: any) { if (!e.message?.includes('Duplicate key name')) throw e; }
    try {
      await conn.execute(`ALTER TABLE company_invoices DROP INDEX uq_ci_period`);
    } catch (e: any) { if (!e.message?.includes("check that column/key exists") && !e.message?.includes("check that it exists")) throw e; }
    // Rechnungsfahrten, die der Admin bewusst nicht über das System abrechnet
    await conn.execute(`
      CREATE TABLE IF NOT EXISTS calendar_invoice_ignored (
        uid VARCHAR(191) NOT NULL,
        note VARCHAR(255) DEFAULT NULL,
        created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
        PRIMARY KEY (uid)
      )
    `);

    // ─── Automatische Rabatte (Rabatte-Tab) ─────────────────────────────
    try {
      await conn.execute(`
        CREATE TABLE IF NOT EXISTS auto_discounts (
          id INT NOT NULL AUTO_INCREMENT,
          name VARCHAR(100) NOT NULL,
          discount_type ENUM('percent','fixed') NOT NULL DEFAULT 'percent',
          discount_value DECIMAL(10,2) NOT NULL,
          zone_scope ENUM('inside','outside','any') NOT NULL DEFAULT 'outside',
          min_km DECIMAL(6,1) DEFAULT NULL,
          max_km DECIMAL(6,1) DEFAULT NULL,
          hour_from TINYINT DEFAULT NULL,
          hour_to TINYINT DEFAULT NULL,
          weekday_mask VARCHAR(20) DEFAULT NULL,
          booking_index_max INT DEFAULT NULL,
          daily_max_uses INT DEFAULT NULL,
          max_uses INT DEFAULT NULL,
          used_count INT NOT NULL DEFAULT 0,
          max_discount_amount DECIMAL(10,2) DEFAULT NULL,
          vehicle_types VARCHAR(50) DEFAULT NULL,
          trip_types VARCHAR(20) DEFAULT NULL,
          start_date DATE DEFAULT NULL,
          end_date DATE DEFAULT NULL,
          booking_start_date DATE DEFAULT NULL,
          booking_end_date DATE DEFAULT NULL,
          active TINYINT(1) NOT NULL DEFAULT 1,
          priority INT NOT NULL DEFAULT 0,
          stackable_with_promo TINYINT(1) NOT NULL DEFAULT 0,
          created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
          PRIMARY KEY (id)
        )
      `);
    } catch (e: any) { console.error('auto_discounts table migration failed:', e.message); }
    // Migration: tables created before discount_type/discount_value existed (CREATE TABLE
    // IF NOT EXISTS above is a no-op on an already-deployed table) still have discount_percent.
    try {
      await conn.execute(`ALTER TABLE auto_discounts ADD COLUMN discount_type ENUM('percent','fixed') NOT NULL DEFAULT 'percent'`);
    } catch (e: any) { if (!e.message?.includes('Duplicate column')) console.error('auto_discounts.discount_type migration failed:', e.message); }
    try {
      await conn.execute(`ALTER TABLE auto_discounts ADD COLUMN discount_value DECIMAL(10,2) DEFAULT NULL`);
    } catch (e: any) { if (!e.message?.includes('Duplicate column')) console.error('auto_discounts.discount_value migration failed:', e.message); }
    try {
      await conn.execute(`UPDATE auto_discounts SET discount_value = discount_percent WHERE discount_value IS NULL AND discount_percent IS NOT NULL`);
    } catch (e: any) { if (!e.message?.includes("Unknown column")) console.error('auto_discounts discount_value backfill failed:', e.message); }
    // discount_percent is fully superseded by discount_type/discount_value (values already
    // backfilled above) — its lingering NOT NULL constraint blocks new INSERTs that no
    // longer populate it, so relax it rather than requiring every future write to set it.
    try {
      await conn.execute(`ALTER TABLE auto_discounts MODIFY COLUMN discount_percent DECIMAL(5,2) NULL DEFAULT NULL`);
    } catch (e: any) { if (!e.message?.includes("Unknown column")) console.error('auto_discounts.discount_percent relax migration failed:', e.message); }
    try {
      await conn.execute(`ALTER TABLE auto_discounts ADD COLUMN booking_start_date DATE DEFAULT NULL`);
    } catch (e: any) { if (!e.message?.includes('Duplicate column')) console.error('auto_discounts.booking_start_date migration failed:', e.message); }
    try {
      await conn.execute(`ALTER TABLE auto_discounts ADD COLUMN booking_end_date DATE DEFAULT NULL`);
    } catch (e: any) { if (!e.message?.includes('Duplicate column')) console.error('auto_discounts.booking_end_date migration failed:', e.message); }
    try {
      // Tägliches Kontingent (z.B. "erste 3 Buchungen pro Tag") — kein Reset-Feld nötig,
      // der Verbrauch wird immer live gegen den heutigen Kalendertag gezählt.
      await conn.execute(`ALTER TABLE auto_discounts ADD COLUMN daily_max_uses INT DEFAULT NULL`);
    } catch (e: any) { if (!e.message?.includes('Duplicate column')) console.error('auto_discounts.daily_max_uses migration failed:', e.message); }
    try {
      await conn.execute(`ALTER TABLE bookings ADD COLUMN auto_discount_id INT DEFAULT NULL`);
    } catch (e: any) { if (!e.message?.includes('Duplicate column')) console.error('auto_discount_id migration failed:', e.message); }
    try {
      await conn.execute(`ALTER TABLE bookings ADD COLUMN auto_discount_amount DOUBLE DEFAULT NULL`);
    } catch (e: any) { if (!e.message?.includes('Duplicate column')) console.error('auto_discount_amount migration failed:', e.message); }
    try {
      await conn.execute(`ALTER TABLE bookings ADD INDEX idx_phone_e164 (phone_e164)`);
    } catch (e: any) { if (!e.message?.includes('Duplicate key name')) console.error('idx_phone_e164 migration failed:', e.message); }
    try {
      await conn.execute(`INSERT IGNORE INTO settings (setting_key, setting_value) VALUES ('auto_discounts_enabled', '1')`);
    } catch (e: any) { console.error('auto_discounts_enabled seed failed:', e.message); }
    try {
      // Default '0' = §51 PBefG floor bleibt geschützt. Nur bewusst über den Rabatte-Tab
      // auf '1' umschaltbar — dann dürfen Rabatte den Pflichttarif unterschreiten.
      await conn.execute(`INSERT IGNORE INTO settings (setting_key, setting_value) VALUES ('auto_discount_ignore_pg_floor', '0')`);
    } catch (e: any) { console.error('auto_discount_ignore_pg_floor seed failed:', e.message); }
    try {
      // Standard: Rabatte-Zeile wird der Kundin/dem Kunden per E-Mail NICHT einzeln
      // ausgewiesen — nur der Endpreis. Admin kann das im Rabatte-Tab umschalten.
      await conn.execute(`INSERT IGNORE INTO settings (setting_key, setting_value) VALUES ('auto_discount_show_in_email', '0')`);
    } catch (e: any) { console.error('auto_discount_show_in_email seed failed:', e.message); }
    // Uhrzeit-Fenster minutengenau (0–1439), getrennt nach Fahrtzeit und Buchungszeit
    // (Buchungszeit = deutsche Uhrzeit, zu der der Kunde bucht). Kundentexte je Sprache,
    // Banner-/Countdown-Schalter je Regel.
    for (const [col, def] of [
      ['trip_time_from', 'SMALLINT DEFAULT NULL'],
      ['trip_time_to', 'SMALLINT DEFAULT NULL'],
      ['booking_time_from', 'SMALLINT DEFAULT NULL'],
      ['booking_time_to', 'SMALLINT DEFAULT NULL'],
      ['label_de', 'VARCHAR(80) DEFAULT NULL'],
      ['label_en', 'VARCHAR(80) DEFAULT NULL'],
      ['label_tr', 'VARCHAR(80) DEFAULT NULL'],
      ['show_in_banner', 'TINYINT(1) NOT NULL DEFAULT 0'],
      ['show_countdown', 'TINYINT(1) NOT NULL DEFAULT 1'],
      ['show_remaining', 'TINYINT(1) NOT NULL DEFAULT 1'],
      ['price_basis', "ENUM('any','pflichttarif','normal') NOT NULL DEFAULT 'any'"],
      ['visitor_min_km', 'DECIMAL(6,1) DEFAULT NULL'],
      ['visitor_max_km', 'DECIMAL(6,1) DEFAULT NULL'],
      ['visitor_unknown_ok', 'TINYINT(1) NOT NULL DEFAULT 1'],
      // Mindest-Besuchsnummer des Geräts (NULL = egal). Wiederkehrende Besucher
      // konvertieren 2–3× besser als Erstbesucher, haben aber beim letzten Mal nicht
      // gebucht — ein belastbarerer Rabatt-Auslöser als die Verweildauer.
      ['visit_min', 'INT DEFAULT NULL'],
      // Festpreisrouten sind oft schon bewusst günstig kalkuliert. Standard 0: ein
      // automatischer Rabatt kommt dort NICHT obendrauf; pro Regel bewusst freischaltbar.
      ['allow_fixed_routes', 'TINYINT(1) NOT NULL DEFAULT 0'],
      // "Ruhiger Tag": Regel greift nur, wenn das Fahrtdatum schwächer gebucht ist als
      // üblich (pace = gebucht / erwartet < Wert, siehe services/demandPace.ts). NULL = aus.
      ['demand_pace_max', 'DECIMAL(4,2) DEFAULT NULL'],
      // Höchstzahl rabattierter Buchungen je FAHRTdatum (daily_max_uses zählt den Buchungstag).
      ['trip_date_max_uses', 'INT DEFAULT NULL'],
      // Besucherkreis nach IP-Bypass-Entfernung (Pflichtgebiet-Tab, z. B. 70 km):
      // NULL = bisheriges Verhalten (Fernbesucher ausgeschlossen, Pflichttarif-Boden gilt),
      // 'fern' = nur Fernbesucher, 'nah' = nur Einheimische, 'alle' = alle Besucher.
      // 'nah'/'alle' rabattieren auch unter dem Pflichttarif (§51-Boden für diese Regel aus).
      ['ip_bypass_mode', "VARCHAR(10) DEFAULT NULL"],
      // Hin & Rück hat schon prices.roundtrip_discount — dort gilt stattdessen dieser Wert.
      ['roundtrip_value', 'DECIMAL(10,2) DEFAULT NULL'],
      // 1 = Firmen-/Rechnungskunden ausgeschlossen (B2B-Login, freigeschaltete Rechnungskunden,
      // früher mit Firmenrechnung gebucht) — die Firma zahlt, ein Rabatt bringt dort nichts.
      ['exclude_business', 'TINYINT(1) NOT NULL DEFAULT 0'],
      // Fahrt höchstens so viele Tage nach heute (NULL = egal). Für Ruhiger-Tag-Regeln: weit
      // entfernte Tage haben nur ein schwaches Auslastungssignal — dort nur der kleine Rabatt.
      ['max_days_ahead', 'INT DEFAULT NULL'],
      // "Boş saat": Regel greift nur, wenn im Tagesplan (Buchungen + Kalender) im Fenster
      // ±gap_window_minutes um die Abholzeit höchstens gap_max_rides Fahrten stehen.
      ['gap_window_minutes', 'INT DEFAULT NULL'],
      ['gap_max_rides', 'INT DEFAULT NULL'],
      // Leerfahrt: Rabatt, wenn die Abholung höchstens leer_radius_km vom Ziel einer geplanten
      // Fahrt entfernt ist und leer_after_min–leer_before_min nach deren Ankunft liegt.
      ['leer_radius_km', 'DECIMAL(6,1) DEFAULT NULL'],
      ['leer_after_min', 'INT DEFAULT NULL'],
      ['leer_before_min', 'INT DEFAULT NULL'],
      // 'muenchen' = nur Flughafen → Stadt München, Rückweg-Abholung in München; NULL = überall
      ['leer_area', 'VARCHAR(20) DEFAULT NULL'],
      // München-Modus: Fahrtziel darf auch im Umland liegen, höchstens so weit vom Marienplatz
      ['leer_end_km', 'DECIMAL(5,1) DEFAULT NULL'],
      // München-Modus: PLZ, deren Fahrtziel nicht zählt (NULL = Standardliste Dachau/Karlsfeld/
      // Unter-/Oberschleißheim, '' = keine Ausschlüsse)
      ['leer_exclude_plz', 'VARCHAR(500) DEFAULT NULL'],
      // 'autopilot' = Wert wird je Besucher von services/rabattAutopilot.ts bestimmt
      ['dynamic_mode', 'VARCHAR(20) DEFAULT NULL'],
    ]) {
      try {
        await conn.execute(`ALTER TABLE auto_discounts ADD COLUMN ${col} ${def}`);
      } catch (e: any) { if (!e.message?.includes('Duplicate column')) console.error(`auto_discounts.${col} migration failed:`, e.message); }
    }
    // Rabatt-Autopilot: eine Regelzeile (anfangs AUS) + Angebote je Besucher/Strecke
    try {
      await conn.execute(`
        INSERT INTO auto_discounts (name, discount_type, discount_value, zone_scope, min_km, booking_index_max,
          exclude_business, ip_bypass_mode, priority, active, show_in_banner, show_countdown, show_remaining,
          label_de, label_en, label_tr, dynamic_mode)
        SELECT 'Rabatt-Autopilot', 'percent', 7, 'any', 25, 2, 1, 'alle', 25, 0, 0, 0, 0,
          'Sonderangebot · solange verfügbar', 'Special offer · while available', 'Özel teklif · sınırlı sayıda', 'autopilot'
        FROM DUAL WHERE NOT EXISTS (SELECT 1 FROM auto_discounts WHERE dynamic_mode = 'autopilot')`);
    } catch (e: any) { console.error('autopilot rule seed failed:', e.message); }
    try {
      await conn.execute(`
        CREATE TABLE IF NOT EXISTS autopilot_offers (
          id INT NOT NULL AUTO_INCREMENT,
          visitor_id VARCHAR(64) NOT NULL,
          session_id VARCHAR(64) DEFAULT NULL,
          route_key VARCHAR(200) NOT NULL,
          trip_date DATE DEFAULT NULL,
          km DECIMAL(6,1) DEFAULT NULL,
          percent TINYINT NOT NULL DEFAULT 0,
          holdout TINYINT(1) NOT NULL DEFAULT 0,
          score DECIMAL(4,3) DEFAULT NULL,
          p_model DECIMAL(4,3) DEFAULT NULL,
          reasons VARCHAR(255) DEFAULT NULL,
          created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
          expires_at DATETIME NOT NULL,
          booking_id INT DEFAULT NULL,
          PRIMARY KEY (id),
          KEY idx_visitor_route (visitor_id, route_key),
          KEY idx_created (created_at)
        ) DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);
    } catch (e: any) { console.error('autopilot_offers table failed:', e.message); }
    // Smart Rabatt: maschinenlesbare Signale, erreichte Stufen-Obergrenze, Grund für „kein Rabatt“.
    // engine = 2 trennt die neue Bewertung von den alten Autopilot-Zeilen (eigene Auswertung).
    for (const [col, def] of [
      ['signals', 'VARCHAR(255) DEFAULT NULL'],
      ['level_cap', 'TINYINT NOT NULL DEFAULT 0'],
      ['blocked', 'VARCHAR(20) DEFAULT NULL'],
      ['engine', 'TINYINT NOT NULL DEFAULT 1'],
    ]) {
      try {
        await conn.execute(`ALTER TABLE autopilot_offers ADD COLUMN ${col} ${def}`);
      } catch (e: any) { if (!e.message?.includes('Duplicate column')) console.error(`autopilot_offers.${col} migration failed:`, e.message); }
    }
    try {
      await conn.execute(`ALTER TABLE autopilot_offers ADD INDEX idx_session (session_id)`);
    } catch (e: any) { if (!e.message?.includes('Duplicate key name')) console.error('autopilot_offers idx_session failed:', e.message); }
    // Einmalig beim Umstieg auf Smart Rabatt: Name, Etikett ohne Dringlichkeit, Schwelle auf neuer Skala
    try {
      const [mig] = await conn.execute(
        `INSERT IGNORE INTO settings (setting_key, setting_value) VALUES ('smart_rabatt_started_at', UTC_TIMESTAMP())`) as any;
      if (mig.affectedRows === 1) {
        await conn.execute(`UPDATE auto_discounts SET name = 'Smart Rabatt', label_de = 'Sonderangebot', label_en = 'Special offer', label_tr = 'Özel teklif' WHERE dynamic_mode = 'autopilot'`);
        await conn.execute(`INSERT INTO settings (setting_key, setting_value) VALUES ('autopilot_min_score', '0.45') ON DUPLICATE KEY UPDATE setting_value = '0.45'`);
      }
      // Bewertung Fassung 3 (freie Stunde nur nah am Datum und tagsüber): Auswertung beginnt neu
      const [mig3] = await conn.execute(
        `INSERT IGNORE INTO settings (setting_key, setting_value) VALUES ('smart_engine3_at', UTC_TIMESTAMP())`) as any;
      if (mig3.affectedRows === 1) {
        await conn.execute(`UPDATE settings SET setting_value = UTC_TIMESTAMP() WHERE setting_key = 'smart_rabatt_started_at'`);
      }
    } catch (e: any) { console.error('smart rabatt migration failed:', e.message); }
    try {
      // Alte ganzstündige Fahrtzeit (hour_from/hour_to) → Minuten. Speichern einer Regel setzt
      // hour_from/hour_to auf NULL, daher läuft diese Übernahme pro Regel nur ein einziges Mal.
      await conn.execute(`UPDATE auto_discounts SET trip_time_from = hour_from * 60, trip_time_to = hour_to * 60
        WHERE hour_from IS NOT NULL AND hour_to IS NOT NULL AND trip_time_from IS NULL AND trip_time_to IS NULL`);
    } catch (e: any) { console.error('auto_discounts trip_time backfill failed:', e.message); }
    for (const [key, val] of [
      ['auto_discount_red_badge_enabled', '1'],
      ['auto_discount_countdown_enabled', '1'],
      ['auto_discount_banner_enabled', '0'],
      ['auto_discount_remaining_enabled', '1'],
      ['auto_discount_vpn_as_unknown', '1'],
      // Hauptschalter für alle Ruhiger-Tag-Regeln (andere Rabatte unberührt). Start: aus.
      ['demand_discount_enabled', '0'],
      // Hauptschalter für alle Boş-saat-Regeln (Lücken im Tagesplan). Start: aus.
      ['gap_discount_enabled', '0'],
      // Hauptschalter für alle Leerfahrt-Regeln. Start: aus.
      ['leer_discount_enabled', '0'],
      // Leerfahrt nur, wenn laut Dispo ein eigenes Auto frei wird / nur für Fahrten zum Flughafen
      ['leer_own_car_only', '1'],
      ['leer_to_airport_only', '1'],
      ['demand_min_expected', '2'],
      ['demand_horizon_days', '14'],
      // Fahrzeuge um die Abholzeit belegt (±Fenster) → kein automatischer Rabatt.
      ['auto_discount_capacity_enabled', '1'],
      ['auto_discount_capacity_vehicles', '3'],
      ['auto_discount_capacity_window', '45'],
      ['capacity_by_cars', '1'],
      ['capacity_ride_min', '105'],
      ['capacity_ride_min_work', '120'],
      ['capacity_work_from', '420'],
      ['capacity_work_to', '1140'],
      // Smart Rabatt: welche Signale zählen; Hinweis „automatisiert personalisierter Preis“ (EGBGB Art. 246a).
      ['smart_signal_quiet_day', '1'],
      ['smart_signal_gap', '1'],
      ['smart_gap_days', '7'],
      ['smart_dwell_seconds', '30'],
      ['smart_target_enabled', '1'],
      ['smart_target_low', '10'],
      ['smart_target_high', '15'],
      ['smart_target_low_pct', '5'],
      ['smart_target_high_pct', '3'],
      ['smart_signal_behavior', '1'],
      // Weit voraus: Frühbucher (ab N Tagen) und „Stunde sonst ruhig“ (Vergangenheit statt leerem Plan)
      ['smart_signal_early', '1'],
      ['smart_early_days', '30'],
      ['smart_signal_usual_quiet', '1'],
      ['smart_signal_long', '1'],
      ['smart_busy_hours', '1'],
      ['smart_price_notice_enabled', '1'],
      // Saisonale Hero-Bilder der Startseite: Zeitraum (Berliner Datum, beide Tage inklusive) → Bild.
      // Pflege im Admin (System → Hero-Kalender); außerhalb der Zeiträume das Standard-Hero.
      ['hero_seasons_enabled', '1'],
      ['hero_seasons', JSON.stringify([
        { id: 'winter', name: 'Winterbeginn', start: '2026-11-22', end: '2026-11-28', enabled: true, img: 'winter' },
        { id: 'advent-1', name: '1. Advent', start: '2026-11-29', end: '2026-12-05', enabled: true, img: 'advent-1' },
        { id: 'advent-2', name: '2. Advent', start: '2026-12-06', end: '2026-12-12', enabled: true, img: 'advent-2' },
        { id: 'advent-3', name: '3. Advent', start: '2026-12-13', end: '2026-12-19', enabled: true, img: 'advent-3' },
        { id: 'advent-4', name: '4. Advent', start: '2026-12-20', end: '2026-12-23', enabled: true, img: 'advent-4' },
        { id: 'weihnachten', name: 'Weihnachten', start: '2026-12-24', end: '2026-12-26', enabled: true, img: 'weihnachten' },
        { id: 'silvester-2027', name: 'Silvester / Neujahr 2027', start: '2026-12-27', end: '2027-01-06', enabled: true, img: 'silvester-2027' },
        { id: 'fasching', name: 'Faschingsferien', start: '2027-01-18', end: '2027-02-14', enabled: true, img: 'fasching' },
        { id: 'ostern', name: 'Osterferien', start: '2027-02-15', end: '2027-04-04', enabled: true, img: 'ostern' },
        { id: 'pfingsten', name: 'Pfingstferien', start: '2027-04-12', end: '2027-05-30', enabled: true, img: 'pfingsten' },
        { id: 'sommer', name: 'Sommerferien', start: '2027-06-07', end: '2027-08-22', enabled: true, img: 'sommer' },
        { id: 'oktoberfest', name: 'Oktoberfest', start: '2027-08-23', end: '2027-10-03', enabled: true, img: 'oktoberfest' },
        { id: 'herbst', name: 'Herbstferien', start: '2027-10-04', end: '2027-11-07', enabled: true, img: 'herbst' },
      ])],
    ]) {
      try {
        await conn.execute(`INSERT IGNORE INTO settings (setting_key, setting_value) VALUES (?, ?)`, [key, val]);
      } catch (e: any) { console.error(`${key} seed failed:`, e.message); }
    }
    // ────────────────────────────────────────────────────────────────────

    // Hero-Kalender: Halloween (18.–31.10.2027) einmalig ergänzen, falls noch nicht vorhanden —
    // überlagert dort die Herbstferien (später beginnender Zeitraum gewinnt), ab 1.11. wieder Herbst
    try {
      const [hs] = await conn.execute(`SELECT setting_value FROM settings WHERE setting_key = 'hero_seasons'`) as any;
      if (hs[0]) {
        const list = JSON.parse(hs[0].setting_value || '[]');
        if (Array.isArray(list) && !list.some((x: any) => x?.img === 'halloween')) {
          list.push({ id: 'halloween', name: 'Halloween', start: '2027-10-18', end: '2027-10-31', enabled: true, img: 'halloween' });
          list.sort((a: any, b: any) => String(a.start).localeCompare(String(b.start)));
          await conn.execute(`UPDATE settings SET setting_value = ? WHERE setting_key = 'hero_seasons'`, [JSON.stringify(list)]);
        }
      }
    } catch (e: any) { console.error('hero_seasons halloween migration failed:', e.message); }

    // Seed default prices if not exists
    const [priceRows] = await conn.execute('SELECT COUNT(*) as count FROM prices') as any;
    if (priceRows[0].count === 0) {
      await conn.execute(`INSERT INTO prices (vehicle_type, base_price, price_per_km) VALUES ('kombi', 8.00, 2.10)`);
      await conn.execute(`INSERT INTO prices (vehicle_type, base_price, price_per_km) VALUES ('van', 10.00, 2.20)`);
      await conn.execute(`INSERT INTO prices (vehicle_type, base_price, price_per_km) VALUES ('grossraumtaxi', 15.00, 2.40)`);
      console.log('Default prices seeded.');
    }

    // Seed default admin user if not exists
    const [adminRows] = await conn.execute('SELECT COUNT(*) as count FROM admin_users') as any;
    if (adminRows[0].count === 0) {
      const defaultPassword = process.env.ADMIN_DEFAULT_PASSWORD;
      if (!defaultPassword) {
        console.warn('admin_users is empty and ADMIN_DEFAULT_PASSWORD is not set — skipping admin seed. Set ADMIN_DEFAULT_PASSWORD and restart to create the initial admin account.');
      } else {
        const passwordHash = bcrypt.hashSync(defaultPassword, 10);
        await conn.execute('INSERT INTO admin_users (username, password_hash) VALUES (?, ?)', ['admin', passwordHash]);
        console.log('Default admin user created (password not logged).');
      }
    }

    console.log('Database initialized successfully.');
  } finally {
    await conn.end().catch(() => {});
  }
}

// Diagnostic: test MySQL connectivity
export async function testConnection(): Promise<{ ok: boolean; error?: string; code?: string; host?: string }> {
  try {
    const conn = await mysql.createConnection(getDbConfig());
    const [rows] = await conn.execute('SELECT 1 as test') as any;
    await conn.end().catch(() => {});
    return { ok: true, host: getDbConfig().host || 'not set' };
  } catch (err: any) {
    return {
      ok: false,
      error: err.message || String(err),
      code: err.code || err.errno || 'unknown',
      host: getDbConfig().host || 'not set',
    };
  }
}

export default { query, run };
