import { plzFareFloor } from '../utils/plzFloor';
import { startCancelMark, cancelMarkResult, cancelMarkText } from '../services/calendarCancel';
import { linkBookingToOffer } from '../services/rabattAutopilot';
import { slotNotesInTime, SlotLeg } from '../services/slotOffer';
import { Router, Request, Response } from 'express';
import { v4 as uuidv4 } from 'uuid';
import crypto from 'crypto';
import { query, run } from '../db';
import { freeBookingNumber } from '../utils/bookingNumber';
import { sendAllNotifications, sendPartnerBookingCopy, BookingNotificationData } from '../services/notifications';
import { tripInZone, haversineKm, PgConfig, Coords } from '../utils/geo';
import { geocodeAddress } from './maps';
import { geocodeCached } from '../services/leerfahrt';
import { findFixedRoute, getFixedPrice } from './fixed-routes';
import { getVisitorCoords, getClientIp } from '../utils/ipGeo';
import { isRateLimited, registerFailure, clearRateLimit } from '../utils/rateLimit';
import { assertTransferAllowed, InvoiceCustomer, rememberInvoiceAddress } from './invoiceCustomers';
import { parsePhone } from '../utils/phone';
import { enrichBookingLineType } from '../services/phoneLookup';
import { getCompanyAuth } from '../middleware/companyAuth';
import { variantString } from '../utils/experiments';
import { resolveAutoDiscount, countCustomerBookings, countVisitorSessions, ruleLabels, ruleIgnoresPgFloor, appliedValue, isBusinessCustomer, visitorIsFarAway } from '../services/autoDiscount';
import { visitorDistanceToBase } from '../services/visitorDistance';
import { roundPriceUp } from '../utils/price';
import { chargeSavedCard, createAnonymousSetupIntent, getPaymentMethodCardInfo, createBookingPaymentIntent, updateBookingPaymentIntentAmount, verifyBookingPaymentIntent } from '../services/stripeCards';
import { berlinWallNow, parseClock, rideBeforeNightEnds } from '../utils/nightWindow';
import { socialProofPlace, socialProofGuestName, socialProofRoundMins, isSocialProofTest } from '../utils/socialProofPlace';
import { berlinNowSql } from '../utils/berlinTime';
import { bookingConfirmUrl, mailOpenPixelUrl } from '../utils/bookingConfirmToken';
import { brandOf } from '../services/mailBrand';
import { normalizePickup, wallMs, toWholeNumber, editHoursFrom, checkCapacity, ruleDependsOnTripTime, BOOKING_EDIT_MAX_DAYS_AHEAD } from '../utils/bookingEdit';

const ENCRYPT_KEY = (process.env.CARD_ENCRYPT_KEY || 'muc-taxi-card-secret-key-32chars!').slice(0, 32);
const IV_LENGTH = 16;

function encrypt(text: string): string {
  const iv = crypto.randomBytes(IV_LENGTH);
  const cipher = crypto.createCipheriv('aes-256-cbc', Buffer.from(ENCRYPT_KEY), iv);
  let encrypted = cipher.update(text);
  encrypted = Buffer.concat([encrypted, cipher.final()]);
  return iv.toString('hex') + ':' + encrypted.toString('hex');
}

function decrypt(text: string): string {
  try {
    const [ivHex, encryptedHex] = text.split(':');
    const iv = Buffer.from(ivHex, 'hex');
    const encrypted = Buffer.from(encryptedHex, 'hex');
    const decipher = crypto.createDecipheriv('aes-256-cbc', Buffer.from(ENCRYPT_KEY), iv);
    let decrypted = decipher.update(encrypted);
    decrypted = Buffer.concat([decrypted, decipher.final()]);
    return decrypted.toString();
  } catch { return '***'; }
}

export { decrypt };

const router = Router();

// Add visitor_id column to bookings if not exists
(async () => {
  try { await run(`ALTER TABLE bookings ADD COLUMN visitor_id VARCHAR(64) DEFAULT NULL`); } catch {}
})();

interface PriceRow {
  base_price: number;
  price_per_km: number;
  roundtrip_discount: number;
  fahrrad_price: number;
  fahrrad_enabled: number;
  min_price: number;
  min_price_km: number;
}

// POST /api/bookings/card-setup-intent - creates an anonymous Stripe customer +
// SetupIntent for a regular (non-company) customer to tokenize their card client-side
// before the booking itself exists.
router.post('/card-setup-intent', async (req: Request, res: Response): Promise<void> => {
  try {
    const { name, email } = req.body;
    const result = await createAnonymousSetupIntent({ name, email });
    res.json(result);
  } catch (err: any) {
    res.status(500).json({ error: err.message || 'Failed to create setup intent' });
  }
});

// POST /api/bookings/card-setup-confirm - read-only lookup of a just-confirmed payment
// method's non-sensitive display info (brand/last4), for the booking review screen.
// No persistence — the booking-creation endpoint independently re-verifies this via
// getPaymentMethodCardInfo before ever writing anything to the database.
router.post('/card-setup-confirm', async (req: Request, res: Response): Promise<void> => {
  try {
    const { payment_method_id } = req.body;
    if (!payment_method_id) { res.status(400).json({ error: 'payment_method_id required' }); return; }
    const result = await getPaymentMethodCardInfo(payment_method_id);
    res.json(result);
  } catch (err: any) {
    res.status(400).json({ error: err.message || 'Invalid payment method' });
  }
});

// POST /api/bookings/payment-intent — create a PaymentIntent for online payment
// (Apple Pay, Link, Klarna etc. via PaymentElement).
router.post('/payment-intent', async (req: Request, res: Response): Promise<void> => {
  try {
    const { amount_eur, name, email } = req.body;
    if (!amount_eur || amount_eur <= 0) { res.status(400).json({ error: 'amount_eur required' }); return; }
    const result = await createBookingPaymentIntent({ amountEur: amount_eur, name, email });
    res.json(result);
  } catch (err: any) {
    res.status(500).json({ error: err.message || 'Failed to create payment intent' });
  }
});

// PUT /api/bookings/payment-intent/:id — update amount when extras change
router.put('/payment-intent/:id', async (req: Request, res: Response): Promise<void> => {
  try {
    const { amount_eur } = req.body;
    if (!amount_eur || amount_eur <= 0) { res.status(400).json({ error: 'amount_eur required' }); return; }
    await updateBookingPaymentIntentAmount(req.params.id, amount_eur);
    res.json({ updated: true });
  } catch (err: any) {
    res.status(500).json({ error: err.message || 'Failed to update payment intent' });
  }
});

// POST /api/bookings - Create new booking
router.post('/', async (req: Request, res: Response): Promise<void> => {
  try {
    const {
      pickup_address,
      dropoff_address,
      pickup_datetime,
      vehicle_type,
      passengers,
      name,
      phone,
      email,
      flight_number,
      flight_validated,
      flight_info,
      pickup_sign,
      child_seat,
      luggage_count,
      notes,
      distance_km,
      duration_minutes,
      payment_method,
      language,
      stripe_customer_id,
      stripe_payment_method_id,
      child_seat_details,
      trip_type,
      return_datetime,
      fahrrad_count,
      anfahrt_cost,
      toll_amount,
      zwischenstopp_address,
      promo_code,
      visitor_id,
      session_id,
      auto_discount_shown,
      pickup_lat,
      pickup_lng,
      dropoff_lat,
      dropoff_lng,
      cost_center,
      rechnung_required,
      rechnung_adresse,
      payment_intent_id,
      return_pickup_address,
      return_dropoff_address,
      return_pickup_lat,
      return_pickup_lng,
      return_dropoff_lat,
      return_dropoff_lng,
      return_distance_km,
      return_duration_minutes,
      return_flight_number,
      return_toll_amount,
      return_anfahrt_cost,
    } = req.body;

    // Validation
    if (!pickup_address || !dropoff_address || !pickup_datetime || !vehicle_type || !passengers || !name || !phone || !email) {
      res.status(400).json({ error: 'Missing required fields' });
      return;
    }

    if (!['kombi', 'van', 'grossraumtaxi'].includes(vehicle_type)) {
      res.status(400).json({ error: 'Invalid vehicle type' });
      return;
    }

    const companyAuth = getCompanyAuth(req);
    let companyData: any = null;
    let transferCustomer: InvoiceCustomer | null = null;
    if (companyAuth) {
      const [company] = await query('SELECT * FROM companies WHERE id = ? AND status = ?', [companyAuth.companyId, 'active']);
      if (!company) { res.status(403).json({ error: 'Company account is not active' }); return; }
      companyData = company;
      const allowed = (company.allowed_payment_methods || 'cash,card').split(',').map((m: string) => m.trim());
      const pm = payment_method || 'cash';
      if (!allowed.includes(pm)) {
        res.status(403).json({ error: 'Payment method not allowed for this account' });
        return;
      }
      if (pm === 'card' && !company.stripe_payment_method_id) {
        res.status(403).json({ error: 'Bitte zuerst eine Kreditkarte in den Einstellungen hinterlegen' });
        return;
      }
    } else if (payment_method === 'ueberweisung') {
      // Öffentlich nur für vom Admin freigeschaltete Rechnungskunden (E-Mail + Telefon),
      // mit Limit offener Überweisungen — siehe routes/invoiceCustomers.ts.
      const check = await assertTransferAllowed(email, phone);
      if (!check.ok) {
        res.status(400).json({ error: check.error });
        return;
      }
      transferCustomer = check.customer;
    } else {
      if (!['cash', 'card'].includes(payment_method || 'cash')) {
        res.status(400).json({ error: 'Invalid payment method' });
        return;
      }
      if (payment_method === 'rechnung') {
        res.status(400).json({ error: 'Invoice payment requires a company account' });
        return;
      }
    }

    // Get price from database
    const [priceRow] = await query<PriceRow>(
      'SELECT base_price, price_per_km, roundtrip_discount, fahrrad_price, fahrrad_enabled, min_price, min_price_km FROM prices WHERE vehicle_type = ?',
      [vehicle_type]
    );
    if (!priceRow) {
      res.status(400).json({ error: 'Vehicle type not found in prices' });
      return;
    }

    const km = parseFloat(distance_km) || 0;
    // §12 Abs. 2 Nr. 10 UStG: Personenbeförderung per Taxi ist bis 50 km ermäßigt (7%),
    // darüber regulär (19%). Bezugsgröße ist die einfache Beförderungsstrecke, nicht Hin+Rück.
    let steuersatz = km > 0 ? (km <= 50 ? 7 : 19) : null;
    const fahrradCount = priceRow.fahrrad_enabled ? (parseInt(fahrrad_count) || 0) : 0;
    const fahrradCost = fahrradCount * (priceRow.fahrrad_price || 0);
    const calculatedPrice = priceRow.base_price + (km * priceRow.price_per_km);
    const oneWayPrice = (priceRow.min_price > 0 && km <= (priceRow.min_price_km || 15))
      ? Math.max(calculatedPrice, priceRow.min_price)
      : calculatedPrice;
    const isRoundtrip = trip_type === 'roundtrip';

    // Validate promo code
    let promoDiscount = 0;
    let validatedPromoCode: string | null = null;
    let promoKombinierbar = false;
    if (promo_code) {
      const today = new Date().toISOString().split('T')[0];
      const [promo] = await query<any>(
        `SELECT * FROM promotions WHERE UPPER(code) = ? AND active = 1
         AND start_date <= ? AND end_date >= ?
         AND (max_uses IS NULL OR used_count < max_uses)`,
        [String(promo_code).toUpperCase(), today, today]
      );
      if (promo) {
        validatedPromoCode = promo.code;
        promoKombinierbar = !!promo.kombinierbar;
      }
    }

    // If promo is not combinable, skip roundtrip_discount
    const discount = (validatedPromoCode && !promoKombinierbar) ? 0 : (priceRow.roundtrip_discount || 0);
    let tripPrice = isRoundtrip
      ? oneWayPrice * 2 * (1 - discount / 100)
      : oneWayPrice;

    // Effective values shown in confirmation emails (overridden inside the zone)
    let effectiveOneWay = oneWayPrice;
    let effectiveRoundtripDiscount = priceRow.roundtrip_discount || 0;

    // --- Fixed-price routes (Festpreisrouten) — legally mandated, overrides all other pricing ---
    let fixedRouteApplied = false;
    try {
      const allRoutes = await query<any>('SELECT * FROM fixed_routes WHERE enabled = 1');
      const match = findFixedRoute(pickup_address, dropoff_address, allRoutes);
      if (match) {
        const fp = getFixedPrice(match, vehicle_type);
        if (fp > 0) {
          effectiveOneWay = fp;
          tripPrice = isRoundtrip ? fp * 2 * (1 - discount / 100) : fp;
          effectiveRoundtripDiscount = discount;
          fixedRouteApplied = true;
        }
      }
    } catch (e) {
      console.error('Fixed-route pricing skipped:', e);
    }

    // --- Pflichtfahrgebiet (mandatory tariff zone) — skipped if a fixed route already applied ---
    let pgFareFloor = 0;
    // Kunde sieht den günstigeren Besucherpreis, weil der IP-Bypass den Pflichttarif
    // umgangen hat? Dann ist der Preis bereits die reduzierte Stufe — ein Rabatt darauf
    // wäre ein zweiter Rabatt (siehe resolveAutoDiscount).
    let visitorPriceByBypass = false;
    try {
      const [pgCfg] = await query<PgConfig>('SELECT * FROM pflichtgebiet_config WHERE id = 1');
      if (pgCfg && pgCfg.enabled && !fixedRouteApplied) {
        let pickupCoords: Coords | null =
          (pickup_lat && pickup_lng) ? { lat: parseFloat(pickup_lat), lng: parseFloat(pickup_lng) } : null;
        let dropoffCoords: Coords | null =
          (dropoff_lat && dropoff_lng) ? { lat: parseFloat(dropoff_lat), lng: parseFloat(dropoff_lng) } : null;
        if (!pickupCoords) pickupCoords = await geocodeAddress(pickup_address);
        if (!dropoffCoords) dropoffCoords = await geocodeAddress(dropoff_address);

        let ipBypass = false;
        if (pgCfg.ip_bypass_enabled) {
          const vc = await getVisitorCoords(req);
          if (vc.lat != null && vc.lng != null) {
            ipBypass = haversineKm(vc.lat, vc.lng, pgCfg.betriebssitz_lat, pgCfg.betriebssitz_lng) > (pgCfg.ip_bypass_distance_km || 100);
          }
        }

        // Bypass greift nur, wenn die Fahrt sonst im Pflichtfahrgebiet gelegen hätte —
        // nur dann ersetzt der Besucherpreis tatsächlich den amtlichen Tarif.
        const tripWouldBeInZone = km <= (pgCfg.radius_km || 50) && tripInZone(pickupCoords, dropoffCoords, pgCfg);
        visitorPriceByBypass = ipBypass && tripWouldBeInZone;

        if (!ipBypass && tripWouldBeInZone) {
          const excludedRows = await query<{ plz: string }>('SELECT plz FROM pflichtgebiet_exclusions WHERE enabled = 1');
          const excludedSet = new Set(excludedRows.map(r => r.plz));
          const pPlz = pickup_address?.match(/\b(\d{5})\b/)?.[1];
          const dPlz = dropoff_address?.match(/\b(\d{5})\b/)?.[1];
          const isExcluded = (pPlz && excludedSet.has(pPlz)) || (dPlz && excludedSet.has(dPlz));

          if (!isExcluded) {
          const [tar] = await query<{ grundgebuehr: number; min_per_km: number }>(
            'SELECT grundgebuehr, min_per_km FROM pflichtgebiet_tarife WHERE vehicle_type = ?',
            [vehicle_type]
          );
          if (tar) {
            let mandatoryOneWay = tar.grundgebuehr + km * tar.min_per_km;
            // Mindestgebühr still applies inside the zone
            if (priceRow.min_price > 0 && km <= (priceRow.min_price_km || 15)) {
              mandatoryOneWay = Math.max(mandatoryOneWay, priceRow.min_price);
            }
            const effOneWay = pgCfg.mode === 'replace'
              ? mandatoryOneWay
              : Math.max(oneWayPrice, mandatoryOneWay); // floor
            // Roundtrip discount is optional inside the zone
            const pgDiscount = pgCfg.roundtrip_discount_enabled ? discount : 0;
            tripPrice = isRoundtrip ? effOneWay * 2 * (1 - pgDiscount / 100) : effOneWay;
            pgFareFloor = tripPrice; // promos may not undercut the mandatory fare
            effectiveOneWay = effOneWay;
            effectiveRoundtripDiscount = pgDiscount;
          }
          }
        }
      }
    } catch (e) {
      console.error('Pflichtgebiet pricing skipped:', e);
    }

    // --- Mindestpreis je PLZ (z. B. Erding) — nicht bei Festpreisrouten; Hin-&-Rück-Rabatt gilt danach wie gewohnt ---
    if (!fixedRouteApplied && effectiveOneWay > 0) {
      const plzFloor = await plzFareFloor(pickup_address, dropoff_address);
      if (plzFloor > effectiveOneWay) {
        tripPrice *= plzFloor / effectiveOneWay;
        effectiveOneWay = plzFloor;
      }
    }

    // --- Rückfahrt mit anderer Adresse (Admin-Schalter return_address_enabled) ---
    // Jede Strecke bekommt ihren eigenen Einzelpreis (Festpreis/Pflichttarif über computeRoutePrice),
    // der Hin-&-Rück-Rabatt gilt dann je Strecke statt „Einfach × 2“.
    let customReturn: { from: string; to: string; km: number; legPrice: number; outDiscount: number; retDiscount: number } | null = null;
    const returnFrom = typeof return_pickup_address === 'string' ? return_pickup_address.trim() : '';
    const returnTo = typeof return_dropoff_address === 'string' ? return_dropoff_address.trim() : '';
    const returnKm = parseFloat(return_distance_km) || 0;
    if (isRoundtrip && returnFrom && returnTo && returnKm > 0
      && (returnFrom !== dropoff_address || returnTo !== pickup_address)) {
      const [raSetting] = await query<{ setting_value: string }>(
        "SELECT setting_value FROM settings WHERE setting_key = 'return_address_enabled'"
      );
      if (raSetting?.setting_value === '1') {
        const est = await computeRoutePrice(req, vehicle_type, returnKm, returnFrom, returnTo,
          return_pickup_lat, return_pickup_lng, return_dropoff_lat, return_dropoff_lng, { skipAutoDiscount: true });
        if (est) {
          const [pgCfgR] = await query<PgConfig>('SELECT * FROM pflichtgebiet_config WHERE id = 1');
          const pgDiscount = pgCfgR?.roundtrip_discount_enabled ? discount : 0;
          const outDiscount = pgFareFloor > 0 ? pgDiscount : discount;
          const retDiscount = est.pflichtgebiet ? pgDiscount : discount;
          const outLeg = effectiveOneWay * (1 - outDiscount / 100);
          const retLeg = est.total_price * (1 - retDiscount / 100);
          tripPrice = outLeg + retLeg;
          pgFareFloor = (pgFareFloor > 0 ? outLeg : 0) + (est.pflichtgebiet ? retLeg : 0);
          effectiveRoundtripDiscount = Math.max(outDiscount, retDiscount);
          // USt-Satz nach der längeren Einzelstrecke
          if (Math.max(km, returnKm) > 50) steuersatz = 19;
          customReturn = { from: returnFrom, to: returnTo, km: returnKm, legPrice: est.total_price, outDiscount, retDiscount };
        }
      }
    }

    const parsedAnfahrtCost = (anfahrt_cost ? parseFloat(anfahrt_cost) : 0)
      + (customReturn && return_anfahrt_cost ? parseFloat(return_anfahrt_cost) || 0 : 0);
    const parsedTollAmount = toll_amount ? parseFloat(toll_amount) : 0;
    const parsedReturnToll = customReturn && return_toll_amount ? parseFloat(return_toll_amount) || 0 : 0;

    let plzOut = 0, plzReturn = 0; // je Strecke
    const [plzSetting] = await query<{ setting_value: string }>(
      "SELECT setting_value FROM settings WHERE setting_key = 'plz_surcharge_enabled'"
    );
    if (plzSetting?.setting_value === '1') {
      const plzMatch = pickup_address?.match(/\b(\d{5})\b/);
      if (plzMatch) {
        const [surchargeRow] = await query<{ surcharge: number }>(
          'SELECT surcharge FROM plz_surcharges WHERE plz = ?',
          [plzMatch[1]]
        );
        if (surchargeRow) plzOut = Number(surchargeRow.surcharge) || 0;
      }
      // Rückfahrt mit anderer Abholadresse: deren PLZ-Zuschlag kommt dazu
      const retPlz = customReturn?.from.match(/\b(\d{5})\b/);
      if (retPlz) {
        const [retRow] = await query<{ surcharge: number }>('SELECT surcharge FROM plz_surcharges WHERE plz = ?', [retPlz[1]]);
        if (retRow) plzReturn = Number(retRow.surcharge) || 0;
      }
    }

    // Maut und PLZ-Zuschlag gelten je Strecke, wie auf der Webseite: (Einfach + Maut + Zuschlag) × 2 × (1 − Rabatt).
    // tripPrice / effectiveOneWay ist genau dieser Faktor (1 bei Einzelfahrt, 2 × (1 − Rabatt) bei Hin & Rück),
    // egal ob Festpreisroute, Pflichtgebiet oder Promo den Rabatt verändert haben.
    const perLeg = (out: number, ret: number) => customReturn
      ? out * (1 - customReturn.outDiscount / 100) + ret * (1 - customReturn.retDiscount / 100)
      : effectiveOneWay > 0 ? out * tripPrice / effectiveOneWay : out;
    const tollTotal = perLeg(parsedTollAmount, parsedReturnToll);
    const plzSurcharge = perLeg(plzOut, plzReturn);

    const baseTotal = tripPrice + fahrradCost + parsedAnfahrtCost + tollTotal + plzSurcharge;

    if (validatedPromoCode) {
      const [promo] = await query<any>('SELECT * FROM promotions WHERE code = ?', [validatedPromoCode]);
      if (promo) {
        if (promo.type === 'fixed') {
          promoDiscount = Math.min(parseFloat(promo.value), baseTotal);
        } else {
          promoDiscount = baseTotal * (parseFloat(promo.value) / 100);
        }
        // Höchstbetrag (z. B. Marketing-Gutschein „max. 15 €“)
        if (promo.max_amount != null && Number(promo.max_amount) > 0) promoDiscount = Math.min(promoDiscount, Number(promo.max_amount));
        promoDiscount = Math.round(promoDiscount * 100) / 100;
      }
    }

    let companyDiscount = 0;
    if (companyData && Number(companyData.discount_percent) > 0) {
      const corpPct = Number(companyData.discount_percent);
      if (isRoundtrip && !companyData.discount_kombinierbar) {
        tripPrice = customReturn ? effectiveOneWay + customReturn.legPrice : isRoundtrip ? effectiveOneWay * 2 : effectiveOneWay;
        effectiveRoundtripDiscount = 0;
      }
      const preTotalForDiscount = tripPrice + fahrradCost + parsedAnfahrtCost + tollTotal + plzSurcharge - promoDiscount;
      companyDiscount = Math.round(preTotalForDiscount * (corpPct / 100) * 100) / 100;
    }

    // --- Automatische Rabatte (Rabatte-Tab): kural bazlı, kod gerektirmez ---
    let autoDiscountAmount = 0;
    let autoDiscountId: number | null = null;
    let autoDiscountName: string | null = null;
    let ignorePgFloor = false;
    let autoRuleFloorOff = false; // angewendete Regel hält den §51-Boden bewusst nicht ein
    try {
      // Bölge tespiti: PG bloğundan bağımsız (enabled=0 olsa da) geometri hesaplanır.
      let adZone: 'inside' | 'outside' = 'outside';
      const [pgCfgAd] = await query<PgConfig>('SELECT * FROM pflichtgebiet_config WHERE id = 1');
      if (pgCfgAd) {
        let pCoords: Coords | null =
          (pickup_lat && pickup_lng) ? { lat: parseFloat(pickup_lat), lng: parseFloat(pickup_lng) } : null;
        let dCoords: Coords | null =
          (dropoff_lat && dropoff_lng) ? { lat: parseFloat(dropoff_lat), lng: parseFloat(dropoff_lng) } : null;
        if (!pCoords) pCoords = await geocodeAddress(pickup_address);
        if (!dCoords) dCoords = await geocodeAddress(dropoff_address);
        if (km <= (pgCfgAd.radius_km || 50) && tripInZone(pCoords, dCoords, pgCfgAd)) {
          adZone = 'inside';
        }
      }

      // Telefon zählt mit: Stammkunden buchen oft von einem anderen Gerät/einer anderen
      // E-Mail, die Nummer bleibt meist dieselbe.
      const adPhone = parsePhone(phone);
      const adPhoneE164 = adPhone.ok ? adPhone.e164 : null;
      const customerBookingCount = await countCustomerBookings({
        visitorId: visitor_id || null,
        email: email || null,
        phoneE164: adPhoneE164,
      });
      const businessCustomer = await isBusinessCustomer({
        companyLoggedIn: !!companyData,
        rechnungRequested: !!(rechnung_required && typeof rechnung_adresse === 'string' && rechnung_adresse.trim())
          || payment_method === 'ueberweisung',
        visitorId: visitor_id || null,
        email: email || null,
        phoneE164: adPhoneE164,
      });
      const adVisitor = await visitorDistanceToBase(req);

      const [ignoreFloorSetting] = await query<{ setting_value: string }>(
        "SELECT setting_value FROM settings WHERE setting_key = 'auto_discount_ignore_pg_floor'"
      );
      ignorePgFloor = ignoreFloorSetting?.setting_value === '1';

      const adResult = await resolveAutoDiscount({
        km,
        zone: adZone,
        vehicleType: vehicle_type,
        isRoundtrip,
        pickupRaw: pickup_datetime ? String(pickup_datetime) : null,
        customerBookingCount,
        baseTotal,
        // pgFareFloor > 0 ⇒ der amtliche Tarif wurde angewendet; sonst sieht der Kunde den
        // Normalpreis (auch wenn er wegen IP-Bypass nur für ihn normal ist).
        priceBasis: pgFareFloor > 0 ? 'pflichttarif' : 'normal',
        visitorDistanceKm: adVisitor.distanceKm,
        visitorIsFar: visitorIsFarAway(adVisitor),
        // Leerfahrt-Regeln: Abholort aus dem Formular, sonst einmal geokodiert (gecacht)
        pickupCoords: async () => (pickup_lat && pickup_lng)
          ? { lat: parseFloat(pickup_lat), lng: parseFloat(pickup_lng) }
          : geocodeCached(pickup_address),
        pickupAddress: pickup_address || null,
        dropoffAddress: dropoff_address || null,
        isBusinessCustomer: businessCustomer,
        // Besuchszahl serverseitig zählen — der Client könnte sie sonst hochsetzen und
        // sich so einen Wiederkehrer-Rabatt selbst freischalten.
        visitCount: await countVisitorSessions(visitor_id || null),
        visitorPriceByBypass,
        fixedRouteApplied,
        // Rabatt-Autopilot: nur das in der Vorschau eingefrorene Angebot (nie neu entscheiden)
        autopilot: { mode: 'booking', visitorId: visitor_id || null, sessionId: session_id || null, pickup: pickup_address || null, dropoff: dropoff_address || null },
        discountShown: auto_discount_shown === true,
      });

      if (adResult) {
        // §51 Abs. 5 PBefG: Rabatt darf den Pflichttarif (pgFareFloor) nicht unterschreiten.
        // Wird hier gekappt statt erst am Ende über den Gesamtpreis-Floor — sonst würde
        // die Buchungsbestätigung einen Rabatt zeigen, der den Preis gar nicht verändert hat.
        // Besucherkreis 'nah'/'alle' hält den Boden bewusst nicht ein (Admin-Entscheidung).
        const ruleFloorOff = ruleIgnoresPgFloor(adResult.rule);
        const cappedAmount = (pgFareFloor > 0 && !ignorePgFloor && !ruleFloorOff)
          ? Math.min(adResult.amount, Math.max(0, baseTotal - pgFareFloor))
          : adResult.amount;
        if (cappedAmount > 0) {
          // Promo koduyla birleşmiyorsa büyük olan kazanır
          if (validatedPromoCode && promoDiscount > 0 && !adResult.rule.stackable_with_promo) {
            if (cappedAmount > promoDiscount) {
              promoDiscount = 0;
              validatedPromoCode = null;
              autoDiscountAmount = cappedAmount;
              autoDiscountId = adResult.rule.id;
              autoDiscountName = adResult.rule.name;
              autoRuleFloorOff = ruleFloorOff;
            }
            // aksi halde promo kalır, otomatik indirim uygulanmaz
          } else {
            autoDiscountAmount = cappedAmount;
            autoDiscountId = adResult.rule.id;
            autoDiscountName = adResult.rule.name;
            autoRuleFloorOff = ruleFloorOff;
          }
        }
      }
    } catch (e) {
      console.error('Auto discount skipped:', e);
    }

    let price = Math.max(0, Math.round((baseTotal - autoDiscountAmount - promoDiscount - companyDiscount) * 100) / 100);

    // ignorePgFloor (Rabatte-Tab, bewusst aktiviert) schaltet den §51-Tarifboden für
    // diese Buchung komplett ab — sonst würde dieser generische Sicherheitsnetz-Clamp
    // den oben bereits erlaubten Rabatt gleich wieder rückgängig machen.
    // Ebenso eine angewendete Ruhiger-Tag-Regel mit Besucherkreis 'nah'/'alle'.
    if (companyData && pgFareFloor > 0 && !companyData.pg_discount_override && !ignorePgFloor && !autoRuleFloorOff) {
      price = Math.max(price, Math.round(pgFareFloor * 100) / 100);
    } else if (pgFareFloor > 0 && !companyData && !ignorePgFloor && !autoRuleFloorOff) {
      price = Math.max(price, Math.round(pgFareFloor * 100) / 100);
    }

    // Letzter Schritt: auf 0,50 € aufrunden — identisch mit formatPrice() im Frontend,
    // damit der angezeigte und der abgerechnete/in Rechnung gestellte Betrag immer übereinstimmen.
    price = roundPriceUp(price);

    const booking_number = await freeBookingNumber();

    // Regular (non-company) card bookings: the client already tokenized the card via
    // Stripe SetupIntent — verify the payment method server-side and store only the
    // Stripe references + non-sensitive card display info. No raw card data ever
    // reaches this endpoint.
    let cardInfo: { brand: string; last4: string; exp_month: number; exp_year: number } | null = null;
    if (!companyData && (payment_method || 'cash') === 'card' && stripe_payment_method_id) {
      try {
        cardInfo = await getPaymentMethodCardInfo(stripe_payment_method_id);
      } catch {
        res.status(400).json({ error: 'Invalid or expired payment method' });
        return;
      }
    }

    // Online payment (Apple Pay / Link / Klarna etc.) via PaymentElement — verify
    // the PaymentIntent succeeded before accepting the booking.
    let onlinePaymentVerified = false;
    if (!companyData && payment_intent_id) {
      try {
        const pi = await verifyBookingPaymentIntent(payment_intent_id);
        if (!pi.succeeded) {
          res.status(400).json({ error: 'Payment has not been completed' });
          return;
        }
        onlinePaymentVerified = true;
      } catch {
        res.status(400).json({ error: 'Invalid payment intent' });
        return;
      }
    }

    // Billing address is free-form multi-line text typed by the customer. Normalise
    // here too (not just client-side): drop blank lines and stray indentation so the
    // RECHNUNGSEMPFÄNGER block on the PDF stays tight. /api/bookings is public.
    const rechnungAdresseInput = typeof rechnung_adresse === 'string' && rechnung_adresse.trim()
      ? rechnung_adresse.replace(/\r/g, '').split('\n').map((l: string) => l.trim()).filter(Boolean).join('\n').slice(0, 500)
      : null;
    // Rechnungskunde mit Überweisung: ohne eigene Eingabe gilt die hinterlegte Firmenadresse,
    // und die Rechnung geht nach der Fahrt immer automatisch raus (autoRechnungJob).
    const rechnungAdresseClean = rechnungAdresseInput || (transferCustomer?.rechnung_adresse || null);
    // Überweisung ohne Rechnungsadresse (weder eingegeben noch hinterlegt) wird nicht angenommen —
    // die Rechnung muss an eine Firmenanschrift gehen. Das Formular prüft dasselbe vorher.
    if (transferCustomer && !rechnungAdresseClean) {
      res.status(400).json({ error: 'Für die Zahlung per Überweisung ist eine Rechnungsadresse erforderlich.', field: 'rechnung' });
      return;
    }
    const rechnungRequired = (rechnung_required && rechnungAdresseClean) || transferCustomer ? 1 : 0;

    // Derive the canonical form of the phone number. Advisory only: an unparseable
    // number leaves phone_e164 NULL and the booking is still accepted, because losing
    // a real customer to a false negative costs more than a bad number in the admin.
    const phoneParsed = parsePhone(phone);
    const phoneE164 = phoneParsed.ok ? phoneParsed.e164 : null;

    // Funnel attribution: a company-authenticated request is the B2B portal, never a
    // public web visitor. Never trust a client-supplied `source` — this is why it isn't
    // destructured out of req.body above. See db.ts idx_source_created for how the
    // admin funnel (tracking.ts) uses this to exclude non-web bookings from conversion.
    const bookingSource = companyAuth ? 'portal' : 'web';

    // A/B attribution: recomputed server-side from visitor_id, never trusted from the
    // client — a tampered variant would let a visitor cherry-pick the checkout they see
    // while still being counted under a rollout percentage they don't belong to.
    const expRows = await query<{ setting_key: string; setting_value: string }>(
      "SELECT setting_key, setting_value FROM settings WHERE setting_key LIKE 'experiment_%'"
    );
    const expSettings: Record<string, string> = {};
    for (const row of expRows) expSettings[row.setting_key] = row.setting_value;
    // A visit on the partner site flughafen-muenchen-taxi.de (utils/partnerSite.ts) never saw
    // this site's checkout, so it must not be counted in an A/B variant.
    const [partnerVisit] = visitor_id || session_id
      ? await query<{ site: string }>(
          `SELECT site FROM visitor_sessions WHERE site IS NOT NULL AND (session_id = ? OR visitor_id = ?) LIMIT 1`,
          [session_id || '', visitor_id || ''])
      : [];
    // Herkunftsseite: flughafen-muenchen-taxi.de kennzeichnet seine Buchungen in der Notiz
    // (services/mailBrand.ts). Steuert das Erscheinungsbild der Kundenmails.
    // Ebenso taxifreising.de ("[taxifreising.de]" → 'tf').
    const brandKey = brandOf({ notes }).key;
    const bookingSite = !companyAuth && brandKey !== 'main' ? brandKey : null;
    const experimentVariant = partnerVisit || bookingSite ? null : (variantString(visitor_id, expSettings) || null);

    const result = await run(`
      INSERT INTO bookings (
        booking_number, status, pickup_address, dropoff_address, pickup_datetime,
        vehicle_type, passengers, name, phone, email, flight_number, pickup_sign, child_seat,
        child_seat_details, luggage_count, notes, distance_km, duration_minutes, price, payment_method,
        stripe_customer_id, stripe_payment_method_id, card_brand, card_last4, card_exp_month, card_exp_year, language,
        trip_type, return_datetime, fahrrad_count, anfahrt_cost, zwischenstopp_address,
        promo_code, discount_amount, visitor_id, session_id, source, experiment_variant, flight_validated, flight_info,
        company_id, company_user_id, cost_center, steuersatz,
        rechnung_required, rechnung_adresse, phone_e164, auto_discount_id, auto_discount_amount,
        return_pickup_address, return_dropoff_address, return_pickup_lat, return_pickup_lng,
        return_dropoff_lat, return_dropoff_lng, return_distance_km, return_duration_minutes,
        return_flight_number, oneway_leg_price, return_price, site
      ) VALUES (
        ?, 'new', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?,
        ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
      )
    `, [
      booking_number,
      pickup_address,
      dropoff_address,
      pickup_datetime,
      vehicle_type,
      parseInt(passengers),
      name,
      phone,
      email,
      flight_number || null,
      pickup_sign || null,
      child_seat ? 1 : 0,
      child_seat_details || null,
      parseInt(luggage_count) || 0,
      notes || null,
      km || null,
      parseInt(duration_minutes) || null,
      price,
      payment_method || 'cash',
      cardInfo ? stripe_customer_id : null,
      cardInfo ? stripe_payment_method_id : null,
      cardInfo?.brand || null,
      cardInfo?.last4 || null,
      cardInfo?.exp_month || null,
      cardInfo?.exp_year || null,
      language || 'de',
      trip_type || 'oneway',
      return_datetime || null,
      fahrradCount,
      parsedAnfahrtCost || null,
      zwischenstopp_address || null,
      validatedPromoCode || null,
      promoDiscount > 0 ? promoDiscount : null,
      visitor_id || null,
      session_id || null,
      bookingSource,
      experimentVariant,
      flight_validated || null,
      flight_info || null,
      companyAuth?.companyId || null,
      companyAuth?.companyUserId || null,
      cost_center || null,
      steuersatz,
      rechnungRequired,
      rechnungAdresseClean,
      phoneE164,
      autoDiscountId,
      autoDiscountAmount > 0 ? autoDiscountAmount : null,
      customReturn?.from || null,
      customReturn?.to || null,
      customReturn ? parseFloat(return_pickup_lat) || null : null,
      customReturn ? parseFloat(return_pickup_lng) || null : null,
      customReturn ? parseFloat(return_dropoff_lat) || null : null,
      customReturn ? parseFloat(return_dropoff_lng) || null : null,
      customReturn?.km || null,
      customReturn ? parseInt(return_duration_minutes) || null : null,
      customReturn && return_flight_number ? String(return_flight_number).trim().slice(0, 20) || null : null,
      customReturn ? effectiveOneWay : null,
      customReturn?.legPrice ?? null,
      bookingSite,
    ]);

    // Record the confirmed PaymentIntent for online payments
    if (onlinePaymentVerified && payment_intent_id) {
      await run(
        'UPDATE bookings SET stripe_charge_id = ?, charge_status = ?, stripe_payment_date = NOW() WHERE id = ?',
        [payment_intent_id, 'succeeded', result.insertId]
      );
    }

    // Increment used_count for applied promo
    if (validatedPromoCode) {
      await run('UPDATE promotions SET used_count = used_count + 1 WHERE code = ?', [validatedPromoCode]);
    }
    // Increment used_count for applied auto discount rule (koşullu — max_uses aşımını önler)
    if (autoDiscountId) {
      await run(
        'UPDATE auto_discounts SET used_count = used_count + 1 WHERE id = ? AND (max_uses IS NULL OR used_count < max_uses)',
        [autoDiscountId]
      );
    }

    // Rabatt-Autopilot lernt: Buchung dem Angebot (oder der Kontrollgruppe) zuordnen
    linkBookingToOffer({
      visitorId: visitor_id || null, pickup: pickup_address || null, dropoff: dropoff_address || null,
      tripDate: pickup_datetime ? String(pickup_datetime).replace(' ', 'T').slice(0, 10) : null, bookingId: result.insertId,
    }).catch(err => console.error('autopilot link failed:', err));

    const [newBooking] = await query('SELECT * FROM bookings WHERE id = ?', [result.insertId]);

    // Company card-on-file: charge immediately if this company is configured to
    // charge on booking confirmation rather than manually or on trip completion.
    let chargeResult: { success: boolean; error?: string } | undefined;
    if (companyData && (payment_method || 'cash') === 'card' && companyData.charge_mode === 'on_confirm') {
      chargeResult = await chargeSavedCard(result.insertId, companyData, price);
    }

    // Determine whether this booking warrants an extra phone confirmation as a
    // safety measure (we are open 24/7, but want night bookings guaranteed). The
    // notice appears when the booking arrives during the night window (owner likely
    // asleep) and the ride starts before night_confirm_ride_until o'clock (default 9).
    let nightConfirm = false;
    try {
      const nightRows = await query<{ setting_key: string; setting_value: string }>(
        "SELECT setting_key, setting_value FROM settings WHERE setting_key IN ('night_confirm_enabled', 'night_confirm_start', 'night_confirm_end', 'night_confirm_ride_until')"
      );
      const nightCfg: Record<string, string> = {};
      for (const r of nightRows) nightCfg[r.setting_key] = r.setting_value;
      const nightEnabled = (nightCfg['night_confirm_enabled'] ?? '1') === '1';
      const nightStart = parseInt(nightCfg['night_confirm_start'] ?? '22', 10);
      const nightEnd = parseInt(nightCfg['night_confirm_end'] ?? '7', 10);
      const rideUntil = parseInt(nightCfg['night_confirm_ride_until'] ?? '9', 10);
      const inWindow = (h: number): boolean => {
        if (isNaN(h) || nightStart === nightEnd) return false;
        return nightStart < nightEnd ? (h >= nightStart && h < nightEnd) : (h >= nightStart || h < nightEnd);
      };
      // What counts is WHEN the booking arrives: at night nobody may see it in time.
      // The hint goes out if the ride starts before the next "rideUntil" o'clock
      // (default 09:00) — 06:04 for 08:00 yes, 23:30 for 10:00 next morning no.
      // All in Munich wall time, independent of the server's time zone.
      const nowBerlin = berlinWallNow();
      const bookingHour = Math.floor(nowBerlin.minuteOfDay / 60);
      const pickupWall = Date.parse(`${String(pickup_datetime).slice(0, 16)}:00Z`);
      const cutoffToday = nowBerlin.dayStart + (isNaN(rideUntil) ? 9 : rideUntil) * 3600000;
      const cutoff = nowBerlin.wall < cutoffToday ? cutoffToday : cutoffToday + 86400000;
      nightConfirm = nightEnabled && inWindow(bookingHour) && isFinite(pickupWall) && pickupWall < cutoff;
    } catch (e) {
      console.error('Night-confirm check failed:', e);
    }

    let showAutoDiscountInEmail = false;
    try {
      const [showRow] = await query<{ setting_value: string }>(
        "SELECT setting_value FROM settings WHERE setting_key = 'auto_discount_show_in_email'"
      );
      showAutoDiscountInEmail = showRow?.setting_value === '1';
    } catch (e) {
      console.error('auto_discount_show_in_email lookup failed:', e);
    }

    // Send notifications asynchronously
    const notificationData: BookingNotificationData = {
      booking_number,
      site: bookingSite || undefined,
      name,
      email,
      phone,
      pickup_address,
      dropoff_address,
      pickup_datetime,
      vehicle_type,
      passengers: parseInt(passengers),
      price,
      payment_method: payment_method || 'cash',
      flight_number,
      flight_validated: flight_validated || undefined,
      flight_info: flight_info || undefined,
      pickup_sign: pickup_sign || undefined,
      child_seat: !!child_seat,
      child_seat_details: child_seat_details || undefined,
      luggage_count: parseInt(luggage_count) || 0,
      notes,
      distance_km: km || undefined,
      duration_minutes: parseInt(duration_minutes) || undefined,
      language: language || 'de',
      trip_type: trip_type || 'oneway',
      return_datetime: return_datetime || undefined,
      oneway_price: isRoundtrip && !validatedPromoCode ? effectiveOneWay + plzOut : undefined, // inkl. PLZ-Zuschlag, wie im Formular
      roundtrip_discount: isRoundtrip && !validatedPromoCode ? effectiveRoundtripDiscount : undefined,
      return_pickup_address: customReturn?.from,
      return_dropoff_address: customReturn?.to,
      return_flight_number: customReturn && return_flight_number ? String(return_flight_number).trim() : undefined,
      return_price: customReturn ? customReturn.legPrice + plzReturn : undefined,
      fahrrad_count: fahrradCount || 0,
      fahrrad_price: fahrradCount > 0 ? priceRow.fahrrad_price : undefined,
      fahrrad_total: fahrradCount > 0 ? fahrradCost : undefined,
      anfahrt_cost: parsedAnfahrtCost || undefined,
      zwischenstopp_address: zwischenstopp_address || undefined,
      promo_code: validatedPromoCode || undefined,
      discount_amount: promoDiscount > 0 ? promoDiscount : undefined,
      base_total: (promoDiscount > 0 || autoDiscountAmount > 0) ? baseTotal : undefined,
      night_confirm: nightConfirm,
      company_name: companyData?.company_name || undefined,
      company_discount: companyDiscount > 0 ? companyDiscount : undefined,
      auto_discount_name: autoDiscountName || undefined,
      auto_discount_amount: autoDiscountAmount > 0 ? autoDiscountAmount : undefined,
      auto_discount_show_in_email: showAutoDiscountInEmail,
      rechnung_adresse: rechnungRequired ? rechnungAdresseClean || undefined : undefined,
    };

    // Admin mail gets the "endgültig bestätigen" button (signed link, routes/booking-confirm.ts)
    try { notificationData.confirm_url = bookingConfirmUrl(booking_number); } catch { /* no JWT secret: no button */ }
    // Open pixel in the customer mail — only when switched on in System (mail-open.ts)
    try {
      const [mo] = await query<{ setting_value: string }>("SELECT setting_value FROM settings WHERE setting_key = 'mail_open_tracking_enabled'");
      if (mo?.setting_value === '1') notificationData.open_pixel_url = mailOpenPixelUrl(booking_number);
    } catch { /* no pixel */ }
    // mail_attempts = 0 markiert: Buchungsmails ausstehend (mailRetry sendet nach, falls der Versand
    // hier verloren geht — z. B. Neustart oder Resend kurz nicht erreichbar)
    await run('UPDATE bookings SET mail_attempts = 0 WHERE id = ?', [result.insertId]).catch(() => {});
    // Kein eigener Wagen frei → Hinweis nur in der Nachricht an den Admin (services/slotOffer.ts)
    const slotLeg = (leg: 'out' | 'back', at: unknown, from: string, to: string, km: unknown, minutes: unknown): SlotLeg[] => {
      const m = /^(\d{4}-\d{2}-\d{2})[T ](\d{2}):(\d{2})/.exec(String(at || ''));
      return m ? [{ leg, date: m[1], minute: Number(m[2]) * 60 + Number(m[3]), from, to, km: Number(km) || null, minutes: Number(minutes) || null }] : [];
    };
    slotNotesInTime(result.insertId, visitor_id || null, [
      ...slotLeg('out', pickup_datetime, pickup_address, dropoff_address, distance_km, duration_minutes),
      ...(isRoundtrip ? slotLeg('back', return_datetime, customReturn?.from || dropoff_address, customReturn?.to || pickup_address, customReturn ? null : distance_km, customReturn ? null : duration_minutes) : []),
    ], Number(passengers) > 4 || vehicle_type === 'van' || vehicle_type === 'grossraumtaxi')
      .then(slot_notes => sendAllNotifications({ ...notificationData, slot_notes }, result.insertId)).catch(err => console.error('Notification error:', err));
    sendPartnerBookingCopy(notificationData).catch(err => console.error('Partner booking email error:', err));

    // No-op unless TWILIO_ACCOUNT_SID/TWILIO_AUTH_TOKEN are set. Deliberately not
    // awaited: the customer's confirmation must not wait on an external lookup.
    enrichBookingLineType(result.insertId, phoneE164).catch(err => console.error('Phone lookup error:', err));
    // Rechnungskunde hat eine (neue) Adresse eingegeben → beim nächsten Mal vorhanden
    if (transferCustomer && rechnungAdresseInput && rechnungAdresseInput !== transferCustomer.rechnung_adresse) {
      rememberInvoiceAddress(transferCustomer.id, rechnungAdresseInput).catch(err => console.error('Invoice address save error:', err));
    }

    res.status(201).json({
      success: true,
      booking_number,
      booking: newBooking,
      charge: chargeResult,
      // Same decision as the confirmation mail, so the success page shows the
      // "please also call" notice exactly when the mail does.
      night_confirm: nightConfirm,
    });
  } catch (error) {
    console.error('Error creating booking:', error);
    res.status(500).json({ error: 'Failed to create booking' });
  }
});

export interface RoutePriceEstimate {
  base_price: number;
  price_per_km: number;
  total_price: number;
  /** wie total_price, aber noch nicht auf 0,50 € aufgerundet — für Summen aus mehreren Teilen (services/liveQuote.ts) */
  exact_price: number;
  pflichtgebiet: boolean;
  fixed_route: boolean;
  auto_discount?: PublicAutoDiscount | null;
  /** Regel hinter auto_discount — nur intern, geht nicht an den Kunden */
  auto_discount_id?: number | null;
}

export interface PublicAutoDiscount {
  name: string;
  type: 'percent' | 'fixed';
  value: number;
  amount: number;
  labels: { de: string; en: string; tr: string };
  ends_at: string | null; // nur wenn Countdown global + für die Regel aktiv
  remaining: number | null; // freie Rabattplätze, nur wenn global + für die Regel aktiv
  badge: 'red' | 'classic';
  max_amount: number | null; // Höchstbetrag der Regel — die Fahrzeugkarten rechnen selbst und kappen damit
  personalized?: boolean; // Smart Rabatt: Hinweis „automatisiert personalisierter Preis“ anzeigen
}

export interface RoutePriceOptions {
  visitorId?: string | null;
  sessionId?: string | null;
  /** true nur aus /calculate-price (Buchungsablauf) — dann darf der Rabatt-Autopilot entscheiden */
  autopilot?: boolean;
  /** Live-Ansicht: nur lesen, was dieser Besucher schon hat — kein neues Angebot, keine Statistik */
  autopilotRead?: boolean;
  /** Der Besucher hat den Rabatt auf der Seite gesehen (gilt dann wie bei der Buchung weiter) */
  discountShown?: boolean;
  email?: string | null;
  phone?: string | null;
  pickupDatetime?: string | null;
  tripType?: string | null;
  /** Nur den Streckenpreis (z. B. Rückfahrt mit anderer Adresse) — ohne Automatik-Rabatt-Vorschau */
  skipAutoDiscount?: boolean;
}

// Shared one-way price estimate logic — used by the /calculate-price endpoint
// (live booking flow) and by the public popular-routes teaser prices, so both
// surfaces always agree with the actual tariff engine (fixed routes +
// Pflichtfahrgebiet mandatory zone + min-price floor).
export async function computeRoutePrice(
  req: Request,
  vehicle_type: string,
  distance_km: number,
  pickup_address?: string,
  dropoff_address?: string,
  pickup_lat?: number | string,
  pickup_lng?: number | string,
  dropoff_lat?: number | string,
  dropoff_lng?: number | string,
  options?: RoutePriceOptions
): Promise<RoutePriceEstimate | null> {
  const [priceRow] = await query<PriceRow>(
    'SELECT base_price, price_per_km, roundtrip_discount, fahrrad_price, fahrrad_enabled, min_price, min_price_km FROM prices WHERE vehicle_type = ?',
    [vehicle_type]
  );
  if (!priceRow) return null;

  const km = distance_km;
  const calculatedPrice = priceRow.base_price + (km * priceRow.price_per_km);
  let price = (priceRow.min_price > 0 && km <= (priceRow.min_price_km || 15))
    ? Math.max(calculatedPrice, priceRow.min_price)
    : calculatedPrice;

  // Fixed-price route override (highest priority)
  let fixedRouteMatch = false;
  if (pickup_address && dropoff_address) {
    try {
      const allRoutes = await query<any>('SELECT * FROM fixed_routes WHERE enabled = 1');
      const match = findFixedRoute(pickup_address, dropoff_address, allRoutes);
      if (match) {
        const fp = getFixedPrice(match, vehicle_type);
        if (fp > 0) { price = fp; fixedRouteMatch = true; }
      }
    } catch (e) { console.error('Fixed-route calc-price skipped:', e); }
  }

  // Pflichtfahrgebiet mandatory tariff floor/replace (one-way preview)
  let pflichtgebiet = false;
  let zoneInside = false; // geometrie — auto-discount motoru için, `pgCfg.enabled`'dan bağımsız
  let visitorPriceByBypass = false; // IP-Bypass hat den Pflichttarif ersetzt → Preis ist schon reduziert
  let pgFloorValue: number | null = null; // mandatory tarife tabanı — auto-discount bunun altına inemez
  try {
    const [pgCfg] = await query<PgConfig>('SELECT * FROM pflichtgebiet_config WHERE id = 1');
    if (pgCfg && !fixedRouteMatch) {
      let pickupCoords: Coords | null =
        (pickup_lat && pickup_lng) ? { lat: parseFloat(String(pickup_lat)), lng: parseFloat(String(pickup_lng)) } : null;
      let dropoffCoords: Coords | null =
        (dropoff_lat && dropoff_lng) ? { lat: parseFloat(String(dropoff_lat)), lng: parseFloat(String(dropoff_lng)) } : null;
      if (!pickupCoords && pickup_address) pickupCoords = await geocodeAddress(pickup_address);
      if (!dropoffCoords && dropoff_address) dropoffCoords = await geocodeAddress(dropoff_address);

      if (km <= (pgCfg.radius_km || 50) && tripInZone(pickupCoords, dropoffCoords, pgCfg)) {
        zoneInside = true;
      }

      if (pgCfg.enabled) {
        let ipBypass2 = false;
        if (pgCfg.ip_bypass_enabled) {
          const vc = await getVisitorCoords(req);
          if (vc.lat != null && vc.lng != null) {
            ipBypass2 = haversineKm(vc.lat, vc.lng, pgCfg.betriebssitz_lat, pgCfg.betriebssitz_lng) > (pgCfg.ip_bypass_distance_km || 100);
          }
        }

        visitorPriceByBypass = ipBypass2 && zoneInside;

        if (!ipBypass2 && zoneInside) {
          const excludedRows = await query<{ plz: string }>('SELECT plz FROM pflichtgebiet_exclusions WHERE enabled = 1');
          const excludedSet = new Set(excludedRows.map(r => r.plz));
          const pPlz = pickup_address?.match(/\b(\d{5})\b/)?.[1];
          const dPlz = dropoff_address?.match(/\b(\d{5})\b/)?.[1];
          const isExcluded = (pPlz && excludedSet.has(pPlz)) || (dPlz && excludedSet.has(dPlz));

          if (!isExcluded) {
            const [tar] = await query<{ grundgebuehr: number; min_per_km: number }>(
              'SELECT grundgebuehr, min_per_km FROM pflichtgebiet_tarife WHERE vehicle_type = ?',
              [vehicle_type]
            );
            if (tar) {
              let mandatory = tar.grundgebuehr + km * tar.min_per_km;
              if (priceRow.min_price > 0 && km <= (priceRow.min_price_km || 15)) {
                mandatory = Math.max(mandatory, priceRow.min_price);
              }
              price = pgCfg.mode === 'replace' ? mandatory : Math.max(price, mandatory);
              pflichtgebiet = true;
              pgFloorValue = mandatory;
            }
          }
        }
      }
    }
  } catch (e) {
    console.error('Pflichtgebiet calc-price skipped:', e);
  }

  // Mindestpreis je PLZ — wie POST /api/bookings
  if (!fixedRouteMatch) price = Math.max(price, await plzFareFloor(pickup_address, dropoff_address));

  // Automatische Rabatte — Vorschau (calculate-price). Identisch mit POST /
  // Nur Anwendungsfall unterscheidet: Kundenzahl fehlt evtl. (visitorId/email optional übergeben).
  let autoDiscount: PublicAutoDiscount | null = null;
  let autoDiscountRuleId: number | null = null;
  if (!options?.skipAutoDiscount) try {
    const customerCount = (options?.visitorId || options?.email)
      ? await countCustomerBookings({ visitorId: options?.visitorId, email: options?.email })
      : null;
    const previewVisitor = await visitorDistanceToBase(req);
    // B2B-Login zählt schon in der Vorschau; sonst über Gerät/E-Mail (null = unbekannt)
    const previewBusiness = await isBusinessCustomer({
      companyLoggedIn: !!getCompanyAuth(req),
      visitorId: options?.visitorId || null,
      email: options?.email || null,
    });
    const settingRows = await query<{ setting_key: string; setting_value: string }>(
      `SELECT setting_key, setting_value FROM settings WHERE setting_key IN
        ('auto_discount_ignore_pg_floor', 'auto_discount_red_badge_enabled', 'auto_discount_countdown_enabled', 'auto_discount_remaining_enabled', 'smart_price_notice_enabled')`
    );
    const adSettings = Object.fromEntries(settingRows.map(r => [r.setting_key, r.setting_value]));
    const ignorePgFloor = adSettings.auto_discount_ignore_pg_floor === '1';
    const result = await resolveAutoDiscount({
      km,
      zone: zoneInside ? 'inside' : 'outside',
      vehicleType: vehicle_type,
      isRoundtrip: options?.tripType === 'roundtrip',
      pickupRaw: options?.pickupDatetime || null,
      customerBookingCount: customerCount,
      baseTotal: price,
      priceBasis: pgFloorValue != null ? 'pflichttarif' : 'normal',
      visitorDistanceKm: previewVisitor.distanceKm,
      visitorIsFar: visitorIsFarAway(previewVisitor),
      pickupCoords: async () => (pickup_lat && pickup_lng)
        ? { lat: parseFloat(String(pickup_lat)), lng: parseFloat(String(pickup_lng)) }
        : geocodeCached(pickup_address),
      pickupAddress: pickup_address || null,
      dropoffAddress: dropoff_address || null,
      isBusinessCustomer: previewBusiness,
      // Besuchszahl serverseitig — siehe POST /api/bookings
      visitCount: await countVisitorSessions(options?.visitorId || null),
      visitorPriceByBypass,
      fixedRouteApplied: fixedRouteMatch,
      // Rabatt-Autopilot nur im echten Buchungsablauf (calculate-price mit Besucher)
      autopilot: options?.autopilot ? { mode: options.autopilotRead ? 'booking' : 'preview', visitorId: options.visitorId || null, sessionId: options.sessionId || null,
        pickup: pickup_address || null, dropoff: dropoff_address || null } : undefined,
      discountShown: options?.discountShown === true,
    });
    if (result) {
      // §51 Abs. 5 PBefG: Rabatt darf den Pflichttarif nicht unterschreiten — sonst
      // zeigt die Vorschau einen Rabatt, den POST /api/bookings hinterher wieder kippt.
      // ignorePgFloor (Rabatte-Tab) schaltet diesen Schutz bewusst ab.
      const cappedAmount = (pgFloorValue != null && !ignorePgFloor && !ruleIgnoresPgFloor(result.rule))
        ? Math.min(result.amount, Math.max(0, price - pgFloorValue)) : result.amount;
      if (cappedAmount > 0) {
        const countdownOn = (adSettings.auto_discount_countdown_enabled ?? '1') === '1' && Number(result.rule.show_countdown) === 1;
        autoDiscountRuleId = result.rule.id;
        autoDiscount = {
          name: result.rule.name,
          type: result.rule.discount_type,
          value: appliedValue(result.rule, options?.tripType === 'roundtrip'),
          amount: cappedAmount,
          labels: ruleLabels(result.rule),
          ends_at: countdownOn ? result.endsAt : null,
          remaining: (adSettings.auto_discount_remaining_enabled ?? '1') === '1' && Number(result.rule.show_remaining) === 1 ? result.remaining : null,
          badge: (adSettings.auto_discount_red_badge_enabled ?? '1') === '1' ? 'red' : 'classic',
          max_amount: result.rule.max_discount_amount != null ? Number(result.rule.max_discount_amount) : null,
          personalized: result.rule.dynamic_mode === 'autopilot' && adSettings.smart_price_notice_enabled !== '0',
        };
      }
    }
  } catch (e) {
    console.error('Auto discount preview skipped:', e);
  }

  return {
    base_price: priceRow.base_price,
    price_per_km: priceRow.price_per_km,
    total_price: roundPriceUp(price),
    exact_price: price,
    pflichtgebiet,
    fixed_route: fixedRouteMatch,
    auto_discount: autoDiscount,
    auto_discount_id: autoDiscountRuleId,
  };
}

// Rückfahrt mit anderer Adresse: eigener Streckenpreis (ohne Rabatt) — nur bei eingeschaltetem return_address_enabled
async function returnLegEstimate(req: Request, vehicleType: string, tripType: unknown, leg: any) {
  const km = parseFloat(leg?.distance_km);
  if (tripType !== 'roundtrip' || !leg?.pickup_address || !leg?.dropoff_address || !(km > 0)) return null;
  const [flag] = await query<{ setting_value: string }>(
    "SELECT setting_value FROM settings WHERE setting_key = 'return_address_enabled'"
  );
  if (flag?.setting_value !== '1') return null;
  const est = await computeRoutePrice(req, vehicleType, km, String(leg.pickup_address), String(leg.dropoff_address),
    leg.pickup_lat, leg.pickup_lng, leg.dropoff_lat, leg.dropoff_lng, { skipAutoDiscount: true });
  return est ? { total_price: est.total_price, pflichtgebiet: est.pflichtgebiet, fixed_route: est.fixed_route } : null;
}

// POST /api/bookings/calculate-price - Calculate price
router.post('/calculate-price', async (req: Request, res: Response): Promise<void> => {
  try {
    const {
      vehicle_type, distance_km, pickup_lat, pickup_lng, dropoff_lat, dropoff_lng,
      pickup_address, dropoff_address, visitor_id, email, pickup_datetime, trip_type, session_id, return_leg, price_only,
    } = req.body;

    if (!vehicle_type || distance_km === undefined) {
      res.status(400).json({ error: 'vehicle_type and distance_km required' });
      return;
    }

    const km = parseFloat(distance_km);
    // price_only: nur der Streckenpreis ohne Rabatt-Vorschau (schnell) — z. B. Rückfahrt mit anderer Adresse
    const [estimate, returnLegPrice] = await Promise.all([
      computeRoutePrice(req, vehicle_type, km, pickup_address, dropoff_address, pickup_lat, pickup_lng, dropoff_lat, dropoff_lng, {
        visitorId: visitor_id || null,
        sessionId: session_id || null,
        autopilot: !price_only,
        email: email || null,
        pickupDatetime: pickup_datetime || null,
        tripType: trip_type || null,
        skipAutoDiscount: !!price_only,
      }),
      returnLegEstimate(req, vehicle_type, trip_type, return_leg),
    ]);
    if (!estimate) {
      res.status(404).json({ error: 'Vehicle type not found' });
      return;
    }

    res.json({
      vehicle_type,
      distance_km: km,
      base_price: estimate.base_price,
      price_per_km: estimate.price_per_km,
      total_price: estimate.total_price,
      pflichtgebiet: estimate.pflichtgebiet,
      fixed_route: estimate.fixed_route,
      auto_discount: estimate.auto_discount || null,
      return_leg: returnLegPrice,
    });
  } catch (error) {
    res.status(500).json({ error: 'Failed to calculate price' });
  }
});

// GET /api/bookings/recent-social — anonymised recent bookings for social proof
router.get('/recent-social', async (req: Request, res: Response): Promise<void> => {
  try {
    // Im Admin ausgeschaltet → gar keine Daten herausgeben (nicht nur den Toast verstecken)
    const [flag] = await query<{ setting_value: string }>(
      "SELECT setting_value FROM settings WHERE setting_key = 'social_proof_enabled'"
    );
    if (flag?.setting_value === '0') {
      res.json([]);
      return;
    }
    // Nur bestätigte Buchungen: laut AGB § 2 ist „new“ noch keine feste Buchung. Keine Namen und nur
    // volle Stunden ausgeben, damit sich kein Eintrag einer Person zuordnen lässt (DSGVO).
    const rows = await query<{ name: string; email: string; dropoff_address: string; created_at: string }>(
      `SELECT name, email, dropoff_address, created_at FROM bookings
       WHERE created_at >= NOW() - INTERVAL 48 HOUR AND status NOT IN ('new', 'cancelled')
       ORDER BY created_at DESC LIMIT 20`
    );
    const items: { dest: string; minsAgo: number }[] = [];
    for (const r of rows) {
      const dest = socialProofPlace(r.dropoff_address);
      if (!dest || isSocialProofTest(r.name, r.email)) continue;
      items.push({ dest, minsAgo: socialProofRoundMins(Date.now() - new Date(r.created_at).getTime()) });
    }

    // Fahrten aus dem Google-Kalender (telefonisch/WhatsApp), die in den letzten 48 Std. eingetragen
    // wurden — ohne erkennbare Person oder Ort nicht gezeigt.
    try {
      const nowWall = berlinNowSql().replace(' ', 'T').slice(0, 16);
      const sinceWall = berlinNowSql(new Date(Date.now() - 48 * 3600_000)).replace(' ', 'T').slice(0, 16);
      const cal = await query<{ guest_name: string | null; dropoff_address: string | null; entered_at: string }>(
        `SELECT guest_name, dropoff_address, entered_at FROM calendar_rides
          WHERE kind = 'ride' AND guest_name IS NOT NULL AND entered_at BETWEEN ? AND ?
          ORDER BY entered_at DESC LIMIT 20`, [sinceWall, nowWall]);
      const nowMs = Date.parse(`${nowWall}:00Z`);
      for (const c of cal) {
        const dest = socialProofPlace(c.dropoff_address);
        if (!socialProofGuestName(c.guest_name) || !dest || isSocialProofTest(c.guest_name)) continue;
        items.push({ dest, minsAgo: socialProofRoundMins(nowMs - Date.parse(`${c.entered_at.slice(0, 16)}:00Z`)) });
      }
      items.sort((a, b) => a.minsAgo - b.minsAgo);
    } catch { /* Kalender optional */ }
    res.json(items.slice(0, 20));
  } catch {
    res.json([]);
  }
});

// ─── Self-service booking management ("Buchung verwalten") ───
// Requires booking_number + email match to prevent unauthorized access to
// someone else's booking. Free cancellation up to 3 hours before pickup,
// matching the policy already published in the FAQ / AGB.

const CANCEL_FREE_HOURS = 3;

// Nacht-Stornierung (Admin → Preise): Online-Storno in „Buchung verwalten“ ist gesperrt,
// wenn es JETZT (Münchner Zeit) im Nachtfenster liegt UND die Fahrt startet, bevor das
// Nachtfenster endet (+1 Std. Puffer) — also bevor wir wach sind und reagieren können.
// Beispiel 22–07 Uhr: um 23 Uhr eine Fahrt um 03 Uhr → nur telefonisch; eine Fahrt in zwei
// Tagen um 04 Uhr oder morgen Abend → normales Online-Storno.
async function nightCancelPhoneRequired(pickup: any): Promise<boolean> {
  const rows = await query<{ setting_key: string; setting_value: string }>(
    "SELECT setting_key, setting_value FROM settings WHERE setting_key IN ('night_cancel_enabled', 'night_cancel_start', 'night_cancel_end')"
  );
  const cfg: Record<string, string> = {};
  for (const r of rows) cfg[r.setting_key] = r.setting_value;
  if ((cfg['night_cancel_enabled'] ?? '1') !== '1') return false;
  // z. B. 20:30–08:30: wer in diesem Zeitraum storniert und dessen Fahrt vor 08:30 beginnt, muss anrufen
  const start = parseClock(cfg['night_cancel_start'] ?? '20:30');
  const end = parseClock(cfg['night_cancel_end'] ?? '08:30');
  // pickup_datetime ist Münchner Wandzeit ohne Zeitzone; mysql2 liefert ein Date in lokaler
  // Server-Zeit → die lokalen Felder sind genau die gespeicherten Werte.
  let pickupWall: number;
  if (pickup instanceof Date) {
    pickupWall = Date.UTC(pickup.getFullYear(), pickup.getMonth(), pickup.getDate(), pickup.getHours(), pickup.getMinutes());
  } else {
    const m = String(pickup).match(/^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})/);
    if (!m) return false;
    pickupWall = Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]);
  }
  const now = berlinWallNow();
  return rideBeforeNightEnds({
    nowWall: now.wall, nowMinute: now.minuteOfDay, dayStart: now.dayStart, pickupWall, start, end,
  });
}
// Pro Buchung höchstens eine Warn-Mail je 30 Min. (Kunde klickt evtl. mehrfach)
const nightCancelWarned = new Map<number, number>();

// Brute-force protection for the self-service endpoints. booking_number is
// MAT{YYMMDD}-{4 digits}, i.e. only 9000 values per booking day, so someone who knows
// a customer's email could otherwise walk the keyspace and read their booking, cancel
// their ride, or pull their invoice.
//
// Two independent budgets, whichever runs out first:
//   • per IP    — stops a plain single-host sweep
//   • per email — stops the same victim being targeted from rotating IPs, which is the
//                 shape this attack actually takes
// Only misses count, and any successful match clears both, so genuine customers (incl.
// several sharing a hotel/office IP) are unaffected. 20 is far below the ~9000 needed
// to brute-force, yet way above normal human retyping.
const MANAGE_MAX_FAILURES = 20;
const MANAGE_WINDOW_MS = 15 * 60 * 1000;

function manageRateKeys(req: Request, email: unknown): string[] {
  return [
    `manage:ip:${getClientIp(req) || 'unknown'}`,
    `manage:mail:${String(email ?? '').trim().toLowerCase()}`,
  ];
}

function sanitizeBookingForCustomer(booking: any) {
  if (!booking) return booking;
  const {
    card_number_enc, card_cvv_enc, card_holder, card_expiry,
    visitor_id, company_id, company_user_id, cost_center,
    // Internal invoice bookkeeping — a Resend/API failure message is nothing the
    // customer should see. rechnung_number/_sent_at stay: the download button needs them.
    rechnung_error, rechnung_attempts,
    ...safe
  } = booking;
  const hoursUntilPickup = (new Date(booking.pickup_datetime).getTime() - Date.now()) / 3600000;
  return {
    ...safe,
    can_cancel_free: booking.status !== 'cancelled' && booking.status !== 'completed' && hoursUntilPickup >= CANCEL_FREE_HOURS,
  };
}

// POST /api/bookings/manage/lookup - Look up a booking by number + email (public; email must match)
router.post('/manage/lookup', async (req: Request, res: Response): Promise<void> => {
  try {
    const { booking_number, email } = req.body;
    if (!booking_number || !email) {
      res.status(400).json({ error: 'booking_number and email required' });
      return;
    }
    const rateKeys = manageRateKeys(req, email);
    if (rateKeys.some(k => isRateLimited(k, MANAGE_MAX_FAILURES))) {
      res.status(429).json({ error: 'too_many_attempts' });
      return;
    }

    const [booking] = await query<any>(
      'SELECT * FROM bookings WHERE booking_number = ? AND LOWER(email) = LOWER(?)',
      [String(booking_number).trim(), String(email).trim()]
    );
    if (!booking) {
      rateKeys.forEach(k => registerFailure(k, MANAGE_WINDOW_MS));
      res.status(404).json({ error: 'not_found' });
      return;
    }
    rateKeys.forEach(clearRateLimit);
    const out: any = sanitizeBookingForCustomer(booking);
    out.night_phone_required = out.can_cancel_free ? await nightCancelPhoneRequired(booking.pickup_datetime).catch(() => false) : false;
    out.edit = await manageEditState(booking).catch(() => null);
    res.json(out);
  } catch (error) {
    console.error('Booking manage lookup error:', error);
    res.status(500).json({ error: 'Failed to fetch booking' });
  }
});

// POST /api/bookings/manage/cancel - Self-service cancellation (email must match; free up to 3h before pickup)
router.post('/manage/cancel', async (req: Request, res: Response): Promise<void> => {
  try {
    const { booking_number, email } = req.body;
    if (!booking_number || !email) {
      res.status(400).json({ error: 'booking_number and email required' });
      return;
    }
    const rateKeys = manageRateKeys(req, email);
    if (rateKeys.some(k => isRateLimited(k, MANAGE_MAX_FAILURES))) {
      res.status(429).json({ error: 'too_many_attempts' });
      return;
    }

    const [booking] = await query<any>(
      'SELECT * FROM bookings WHERE booking_number = ? AND LOWER(email) = LOWER(?)',
      [String(booking_number).trim(), String(email).trim()]
    );
    if (!booking) {
      rateKeys.forEach(k => registerFailure(k, MANAGE_WINDOW_MS));
      res.status(404).json({ error: 'not_found' });
      return;
    }
    rateKeys.forEach(clearRateLimit);
    if (booking.status === 'cancelled') {
      res.status(400).json({ error: 'already_cancelled' });
      return;
    }
    if (booking.status === 'completed') {
      res.status(400).json({ error: 'already_completed' });
      return;
    }
    const hoursUntilPickup = (new Date(booking.pickup_datetime).getTime() - Date.now()) / 3600000;
    if (hoursUntilPickup < CANCEL_FREE_HOURS) {
      res.status(400).json({ error: 'cancellation_window_closed' });
      return;
    }

    const { sendCancellationEmail, sendAdminCancellationEmail, sendAdminNightCancelRequestEmail, sendPartnerCancelCopy } = await import('../services/notifications');
    const notificationData = {
      booking_number: booking.booking_number,
      site: booking.site,
      name: booking.name,
      email: booking.email,
      phone: booking.phone,
      pickup_address: booking.pickup_address,
      dropoff_address: booking.dropoff_address,
      pickup_datetime: booking.pickup_datetime,
      vehicle_type: booking.vehicle_type,
      passengers: booking.passengers,
      price: booking.price,
      payment_method: booking.payment_method,
      language: booking.language || 'de',
      child_seat: !!booking.child_seat,
      luggage_count: booking.luggage_count || 0,
      trip_type: booking.trip_type || undefined,
      return_datetime: booking.return_datetime || undefined,
      return_pickup_address: booking.return_pickup_address || undefined,
      return_dropoff_address: booking.return_dropoff_address || undefined,
      return_flight_number: booking.return_flight_number || undefined,
    };

    // Nachts: nicht stornieren, Admin warnen, Kunde muss anrufen
    if (await nightCancelPhoneRequired(booking.pickup_datetime).catch(() => false)) {
      const last = nightCancelWarned.get(booking.id) || 0;
      if (Date.now() - last > 30 * 60_000) {
        nightCancelWarned.set(booking.id, Date.now());
        sendAdminNightCancelRequestEmail(notificationData).catch(err => console.error('Night cancel request email error:', err));
        sendPartnerCancelCopy(notificationData, 'night_request').catch(err => console.error('Partner night cancel email error:', err));
      }
      res.status(409).json({ error: 'night_phone_required', phone: '+4915141620000' });
      return;
    }

    await run("UPDATE bookings SET status = 'cancelled' WHERE id = ?", [booking.id]);
    startCancelMark(booking.id); // ❌ in the Google Calendar entry; the admin mail says how it went
    if (booking.email) {
      sendCancellationEmail(notificationData).catch(err => console.error('Self-service cancellation email error:', err));
    }
    cancelMarkResult(booking.id).then(r => sendAdminCancellationEmail(notificationData, cancelMarkText(r)))
      .catch(err => console.error('Admin cancellation email error:', err));
    sendPartnerCancelCopy(notificationData).catch(err => console.error('Partner cancellation email error:', err));

    res.json({ success: true });
  } catch (error) {
    console.error('Booking manage cancel error:', error);
    res.status(500).json({ error: 'Failed to cancel booking' });
  }
});

// ─── Buchung ändern: Abholzeit, Personen, Gepäck ───
// Der Kunde ändert selbst, bis `booking_edit_hours` (Standard 6 Std.) vor der Abholung. Der
// Preis bleibt unverändert; Personen/Gepäck müssen in die Kapazität des gebuchten Fahrzeugs
// passen (Admin → Preise: Max. Personen / Max. Koffer). Abholzeiten sind Münchner Wanduhrzeit
// (VARCHAR), daher Vergleich in „Wanduhr“-Millisekunden statt mit Date.now().

interface ManageEditState {
  /** Admin-Schalter an und Buchung noch offen (neu/bestätigt) */
  enabled: boolean;
  /** Frist: so viele Stunden vor der Abholung ist Schluss */
  hours: number;
  /** Frist noch nicht abgelaufen */
  can_edit: boolean;
  /** Datum/Uhrzeit nur telefonisch: 'night' = Nachtfenster (wie Nacht-Stornierung), 'discount' = Rabatt hängt am Fahrtdatum */
  time_phone_only: 'night' | 'discount' | null;
  max_passengers: number;
  max_luggage: number;
  /** Frühestens zulässige neue Abholzeit: Änderungsfrist bzw. Mindest-Vorlaufzeit, was größer ist */
  min_new_pickup_hours: number;
}

async function manageEditState(booking: any): Promise<ManageEditState> {
  const rows = await query<{ setting_key: string; setting_value: string }>(
    "SELECT setting_key, setting_value FROM settings WHERE setting_key IN ('booking_edit_enabled', 'booking_edit_hours', 'min_advance_hours')"
  );
  const cfg: Record<string, string> = {};
  for (const r of rows) cfg[r.setting_key] = r.setting_value;
  const hours = editHoursFrom(cfg['booking_edit_hours']);
  const minAdvance = parseFloat(String(cfg['min_advance_hours'] ?? '1.5').replace(',', '.'));
  const [cap] = await query<{ max_passengers: number; max_luggage: number }>(
    'SELECT max_passengers, max_luggage FROM prices WHERE vehicle_type = ?', [booking.vehicle_type]
  );

  const open = booking.status === 'new' || booking.status === 'confirmed';
  const enabled = open && (cfg['booking_edit_enabled'] ?? '1') === '1';
  const pickupWall = wallMs(booking.pickup_datetime);
  const canEdit = enabled && Number.isFinite(pickupWall) && pickupWall - berlinWallNow().wall >= hours * 3600000;

  let timePhoneOnly: ManageEditState['time_phone_only'] = null;
  if (canEdit) {
    if (await nightCancelPhoneRequired(booking.pickup_datetime).catch(() => false)) {
      timePhoneOnly = 'night';
    } else if (booking.auto_discount_id) {
      const [rule] = await query<any>('SELECT * FROM auto_discounts WHERE id = ?', [booking.auto_discount_id]);
      if (!rule || ruleDependsOnTripTime(rule)) timePhoneOnly = 'discount';
    }
  }
  return {
    enabled,
    hours,
    can_edit: canEdit,
    time_phone_only: timePhoneOnly,
    // Ohne Preiszeile (unbekanntes Fahrzeug) darf nichts über den jetzigen Wert hinaus wachsen
    max_passengers: cap?.max_passengers ?? booking.passengers,
    max_luggage: cap?.max_luggage ?? (booking.luggage_count || 0),
    min_new_pickup_hours: Math.max(hours, Number.isFinite(minAdvance) ? minAdvance : 0),
  };
}

// POST /api/bookings/manage/update - Abholzeit / Personen / Gepäck ändern (E-Mail muss passen; bis 6 Std. vor Abholung)
router.post('/manage/update', async (req: Request, res: Response): Promise<void> => {
  try {
    const { booking_number, email, pickup_datetime, passengers, luggage_count } = req.body;
    if (!booking_number || !email) {
      res.status(400).json({ error: 'booking_number and email required' });
      return;
    }
    const rateKeys = manageRateKeys(req, email);
    if (rateKeys.some(k => isRateLimited(k, MANAGE_MAX_FAILURES))) {
      res.status(429).json({ error: 'too_many_attempts' });
      return;
    }

    const [booking] = await query<any>(
      'SELECT * FROM bookings WHERE booking_number = ? AND LOWER(email) = LOWER(?)',
      [String(booking_number).trim(), String(email).trim()]
    );
    if (!booking) {
      rateKeys.forEach(k => registerFailure(k, MANAGE_WINDOW_MS));
      res.status(404).json({ error: 'not_found' });
      return;
    }
    rateKeys.forEach(clearRateLimit);
    if (booking.status === 'cancelled') {
      res.status(400).json({ error: 'already_cancelled' });
      return;
    }
    if (booking.status === 'completed') {
      res.status(400).json({ error: 'already_completed' });
      return;
    }

    const edit = await manageEditState(booking);
    if (!edit.enabled) {
      res.status(403).json({ error: 'edit_disabled' });
      return;
    }
    if (!edit.can_edit) {
      res.status(400).json({ error: 'edit_window_closed', hours: edit.hours });
      return;
    }

    // Nur tatsächlich geänderte Felder prüfen — eine schon vorher über Kapazität liegende
    // Buchung (Admin hat das Limit später gesenkt) bleibt beim Ändern der Uhrzeit unbehelligt.
    const changes: { pickup?: { from: string; to: string }; passengers?: { from: number; to: number }; luggage?: { from: number; to: number } } = {};
    const nowWall = berlinWallNow().wall;

    if (pickup_datetime !== undefined && pickup_datetime !== null && pickup_datetime !== '') {
      const next = normalizePickup(pickup_datetime);
      if (!next) {
        res.status(400).json({ error: 'invalid_datetime' });
        return;
      }
      const current = normalizePickup(booking.pickup_datetime);
      if (next !== current) {
        if (edit.time_phone_only === 'night') {
          res.status(409).json({ error: 'night_phone_required', phone: '+4915141620000' });
          return;
        }
        if (edit.time_phone_only === 'discount') {
          res.status(409).json({ error: 'time_locked', phone: '+4915141620000' });
          return;
        }
        const nextWall = wallMs(next);
        if (nextWall - nowWall < edit.min_new_pickup_hours * 3600000) {
          res.status(400).json({ error: 'pickup_too_soon', hours: edit.min_new_pickup_hours });
          return;
        }
        if (nextWall - nowWall > BOOKING_EDIT_MAX_DAYS_AHEAD * 86400000) {
          res.status(400).json({ error: 'pickup_too_far' });
          return;
        }
        // Neue Zeit liegt ebenfalls im Nachtfenster, in dem wir nicht erreichbar sind → telefonisch
        if (await nightCancelPhoneRequired(next).catch(() => false)) {
          res.status(409).json({ error: 'night_phone_required', phone: '+4915141620000' });
          return;
        }
        if (booking.trip_type === 'roundtrip' && booking.return_datetime) {
          const returnWall = wallMs(booking.return_datetime);
          if (Number.isFinite(returnWall) && nextWall >= returnWall) {
            res.status(400).json({ error: 'return_before_pickup' });
            return;
          }
        }
        changes.pickup = { from: String(booking.pickup_datetime), to: next };
      }
    }

    let nextPassengers: number | undefined;
    if (passengers !== undefined && passengers !== null && passengers !== '') {
      const n = toWholeNumber(passengers);
      if (n === null || n < 1) {
        res.status(400).json({ error: 'invalid_passengers' });
        return;
      }
      if (n !== booking.passengers) {
        nextPassengers = n;
        changes.passengers = { from: booking.passengers, to: n };
      }
    }
    let nextLuggage: number | undefined;
    if (luggage_count !== undefined && luggage_count !== null && luggage_count !== '') {
      const n = toWholeNumber(luggage_count);
      if (n === null) {
        res.status(400).json({ error: 'invalid_luggage' });
        return;
      }
      if (n !== (booking.luggage_count || 0)) {
        nextLuggage = n;
        changes.luggage = { from: booking.luggage_count || 0, to: n };
      }
    }

    // Eine schon über der Kapazität liegende Buchung (Admin hat das Limit später gesenkt) darf nur
    // sinken, nie wachsen — daher gilt als Obergrenze das Maximum aus Limit und jetzigem Wert.
    const capacity = checkCapacity(
      { passengers: nextPassengers, luggage_count: nextLuggage },
      { passengers: Math.max(edit.max_passengers, booking.passengers), luggage: Math.max(edit.max_luggage, booking.luggage_count || 0) },
    );
    if (!capacity.ok) {
      res.status(400).json({
        error: 'capacity_exceeded',
        field: capacity.field,
        max: capacity.field === 'passengers' ? edit.max_passengers : edit.max_luggage,
      });
      return;
    }

    if (!changes.pickup && !changes.passengers && !changes.luggage) {
      res.status(400).json({ error: 'no_changes' });
      return;
    }

    // Status in der WHERE-Klausel: wurde die Buchung inzwischen storniert/abgeschlossen, wird nichts überschrieben
    const sets: string[] = [];
    const vals: any[] = [];
    if (changes.pickup) { sets.push('pickup_datetime = ?'); vals.push(changes.pickup.to); }
    if (changes.passengers) { sets.push('passengers = ?'); vals.push(changes.passengers.to); }
    if (changes.luggage) { sets.push('luggage_count = ?'); vals.push(changes.luggage.to); }
    const result = await run(
      `UPDATE bookings SET ${sets.join(', ')} WHERE id = ? AND status IN ('new', 'confirmed')`,
      [...vals, booking.id]
    );
    if (!result.affectedRows) {
      res.status(409).json({ error: 'not_editable' });
      return;
    }

    await run(
      `INSERT INTO booking_changes (booking_id, booking_number, old_pickup, new_pickup, old_passengers, new_passengers, old_luggage, new_luggage)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        booking.id, booking.booking_number,
        changes.pickup?.from ?? null, changes.pickup?.to ?? null,
        changes.passengers?.from ?? null, changes.passengers?.to ?? null,
        changes.luggage?.from ?? null, changes.luggage?.to ?? null,
      ]
    ).catch(err => console.error('Booking change log error:', err));

    const [updated] = await query<any>('SELECT * FROM bookings WHERE id = ?', [booking.id]);
    const { sendBookingChangeNotifications } = await import('../services/notifications');
    sendBookingChangeNotifications({
      booking_number: updated.booking_number,
      site: updated.site,
      name: updated.name,
      email: updated.email,
      phone: updated.phone,
      pickup_address: updated.pickup_address,
      dropoff_address: updated.dropoff_address,
      pickup_datetime: updated.pickup_datetime,
      vehicle_type: updated.vehicle_type,
      passengers: updated.passengers,
      price: updated.price,
      payment_method: updated.payment_method,
      language: updated.language || 'de',
      child_seat: !!updated.child_seat,
      luggage_count: updated.luggage_count || 0,
      zwischenstopp_address: updated.zwischenstopp_address || undefined,
      zwischenstopp_leg: updated.zwischenstopp_leg || undefined,
      trip_type: updated.trip_type || undefined,
      return_datetime: updated.return_datetime || undefined,
      return_pickup_address: updated.return_pickup_address || undefined,
      return_dropoff_address: updated.return_dropoff_address || undefined,
      return_flight_number: updated.return_flight_number || undefined,
    }, changes).catch(err => console.error('Booking change notification error:', err));

    const out: any = sanitizeBookingForCustomer(updated);
    out.night_phone_required = out.can_cancel_free ? await nightCancelPhoneRequired(updated.pickup_datetime).catch(() => false) : false;
    out.edit = await manageEditState(updated).catch(() => null);
    // Hinweis „Bestätigung per E-Mail“ nur, wenn der Admin diese Mail eingeschaltet hat
    const [customerMail] = await query<{ setting_value: string }>(
      "SELECT setting_value FROM settings WHERE setting_key = 'booking_edit_customer_mail'"
    ).catch(() => [] as { setting_value: string }[]);
    res.json({ success: true, confirmation_mail: (customerMail?.setting_value ?? '1') === '1' && !!updated.email, booking: out });
  } catch (error) {
    console.error('Booking manage update error:', error);
    res.status(500).json({ error: 'Failed to update booking' });
  }
});

// POST /api/bookings/manage/rechnung - Download the invoice that was already sent.
// Public, so it re-checks booking_number + email exactly like /manage/lookup. POST
// rather than a GET link on purpose: the email would otherwise sit in the URL and
// leak into access logs, browser history and Referer headers.
// Rebuilt from the stored render params (rechnung_sent_at keeps Datum identical), so
// the customer gets the same document that was mailed to them.
router.post('/manage/rechnung', async (req: Request, res: Response): Promise<void> => {
  try {
    const { booking_number, email } = req.body;
    if (!booking_number || !email) {
      res.status(400).json({ error: 'booking_number and email required' });
      return;
    }
    const rateKeys = manageRateKeys(req, email);
    if (rateKeys.some(k => isRateLimited(k, MANAGE_MAX_FAILURES))) {
      res.status(429).json({ error: 'too_many_attempts' });
      return;
    }

    const [booking] = await query<any>(
      'SELECT * FROM bookings WHERE booking_number = ? AND LOWER(email) = LOWER(?)',
      [String(booking_number).trim(), String(email).trim()]
    );
    if (!booking) {
      rateKeys.forEach(k => registerFailure(k, MANAGE_WINDOW_MS));
      res.status(404).json({ error: 'not_found' });
      return;
    }
    rateKeys.forEach(clearRateLimit);
    if (!booking.rechnung_number) {
      res.status(404).json({ error: 'no_invoice' });
      return;
    }
    // A cancelled ride's invoice must not stay downloadable: the customer was never
    // driven, so handing them a numbered invoice invites expense-report fraud. The
    // record itself is kept (rechnung_number/_sent_at stay set) — it remains visible
    // in admin and the number is not reused, which is what GoBD requires. Correcting
    // an already-issued invoice is an admin job (Storno-/Gutschrift), not a delete.
    if (booking.status === 'cancelled') {
      res.status(403).json({ error: 'cancelled' });
      return;
    }

    const { fetchBankSettings, generateRechnungPdf } = await import('../services/rechnung');
    const s = await fetchBankSettings();
    const steuersatz = Number(booking.rechnung_mwst);
    const pdfBuffer = await generateRechnungPdf({
      booking,
      rechnungsnummer: booking.rechnung_number,
      mwst: [0, 7, 19].includes(steuersatz) ? (steuersatz as 0 | 7 | 19) : 19,
      lang: booking.rechnung_sprache === 'en' ? 'en' : 'de',
      s,
      empfaenger_adresse: booking.rechnung_adresse || undefined,
      zahlungsart: booking.rechnung_zahlungsart
        || (booking.payment_method === 'card'
          ? 'kreditkarte'
          : booking.payment_method === 'ueberweisung' ? 'ueberweisung' : 'bar'),
      invoice_date: booking.rechnung_sent_at || undefined,
    });

    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="Rechnung_${booking.rechnung_number}.pdf"`);
    res.send(pdfBuffer);
  } catch (error) {
    console.error('Booking manage rechnung error:', error);
    res.status(500).json({ error: 'Failed to render invoice' });
  }
});

// GET /api/bookings/:booking_number - Get booking by number (public)
router.get('/:booking_number', async (req: Request, res: Response): Promise<void> => {
  try {
    const [booking] = await query('SELECT * FROM bookings WHERE booking_number = ?', [req.params.booking_number]);
    if (!booking) {
      res.status(404).json({ error: 'Booking not found' });
      return;
    }
    res.json(booking);
  } catch (error) {
    res.status(500).json({ error: 'Failed to fetch booking' });
  }
});

export default router;
