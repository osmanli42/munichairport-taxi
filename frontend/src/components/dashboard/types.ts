// Shapes of GET /api/admin/dashboard-widgets/overview and /flights
// (backend/src/routes/admin-dashboard-widgets.ts).

export type PlanEntry = {
  time: string;
  drivers: string[];
  title: string;
  from: string | null;
  to: string | null;
  source: 'calendar' | 'booking' | 'booking_only';
  booking_id: number | null;
  booking_number: string | null;
  html_link: string | null;
  duration: number;
  /** Kalendertermin hinter der Fahrt und sein „Ort“-Text; null = steht nicht im Kalender. */
  uid: string | null;
  location: string | null;
};

export type DriverPlan = {
  drivers: Array<{ driver: string; today: number; tomorrow: number; next: PlanEntry | null }>;
  entries: PlanEntry[];
  conflicts: Array<{ driver: string; first: PlanEntry; second: PlanEntry; gap: number; need: number }>;
  unassigned: PlanEntry[];
  known: string[];
};

export type Forecast = {
  month: string;
  realized: number;
  scheduled: number;
  per_day: number;
  remaining_days: number;
  forecast: number;
  prev_month: number;
  last_year: number;
  given?: number;
  include_calendar: boolean;
};

export type MissedDraft = {
  session_id: string;
  pickup: string | null;
  dropoff: string | null;
  price: number | null;
  distance_km: string | null;
  vehicle: string | null;
  last_stage: string | null;
  updated_at: string;
  city: string | null;
  country: string | null;
  gclid: string | null;
  utm_source: string | null;
  ua_device: string | null;
  online: boolean;
};

export type Callback = {
  id: number;
  phone: string;
  name: string | null;
  pickup: string | null;
  dropoff: string | null;
  price: number | null;
  trip_datetime: string | null;
  created_at: string;
};

export type Receivables = {
  invoices: Array<{ id: number; invoice_number: string; total: number; due_date: string | null; reminder_level: number | null; company_name: string | null; overdue: boolean }>;
  invoices_total: number;
  overdue_total: number;
  transfers: { count: number; total: number };
  calendar_open: { count: number; total: number };
};

export type FunnelStage = { visitors: number; ads: number; prices: number; form: number; bookings: number; revenue: number };
export type Funnel = { today: FunnelStage; yesterday: FunnelStage; ads_spend_today: number | null };

export type EventKind = 'holiday' | 'custom' | 'messe' | 'school' | 'football';
export type DashEvent = { id: string; name: string; start: string; end: string; kind: EventKind; note?: string; time?: string };
export type EventSourceKind = 'messe' | 'school' | 'football';
export type EventSources = { switches: Record<EventSourceKind, boolean>; errors: Partial<Record<EventSourceKind, string>> };

export type WidgetOverview = {
  now: string;
  drivers: DriverPlan | null;
  forecast: Forecast | null;
  missed: { drafts: MissedDraft[]; callbacks: Callback[] } | null;
  receivables: Receivables | null;
  funnel: Funnel | null;
  events: DashEvent[] | null;
  event_sources: EventSources | null;
  custom_events: DashEvent[] | null;
};

export type FlightStatus = {
  flight: string;
  status: string | null;
  scheduled: string | null;
  expected: string | null;
  actual: string | null;
  terminal: string | null;
  origin: string | null;
  delay_minutes: number | null;
};

export type FlightRow = {
  time: string;
  flight: string;
  name: string;
  to: string | null;
  source: 'booking' | 'calendar';
  booking_id: number | null;
  html_link: string | null;
  live: boolean;
  status: FlightStatus | null;
};

export type Flights = { enabled: boolean; budget: { used: number; cap: number }; quota?: { limit: number; remaining: number; resetAt: string; calls?: { customer: number; live: number } } | null; flights: FlightRow[] };

/** GET /api/admin/dashboard-widgets/plan: 7 Tage mit Kalendertermin, Fahrer und Wetter. */
export type DashSettings = { day_goal: number; driver_assign: boolean; weather: boolean };
export type DriverChoice = { name: string; kind: 'own' | 'partner' | 'fremd' | 'unknown' };
export type WeatherHour = { t: string; temp: number; icon: string; slick: boolean };
export type WeekPlan = {
  now: string; settings: DashSettings; can_write: boolean; calendar: boolean;
  entries: PlanEntry[]; conflicts: DriverPlan['conflicts']; choices: DriverChoice[]; weather: WeatherHour[];
};

/** GET /api/admin/dashboard-widgets/given: an Fremdfirmen abgegebene Fahrten nach Fahrttag, neueste zuerst. */
export type GivenRide = {
  /** Buchung oder null = steht nur im Kalender */
  id: number | null; time: string; name: string; from: string | null; to: string | null; price: number | null; estimated: boolean; roundtrip: boolean;
  /** abgegebener Teil des Preises */
  given: number; firms: Array<{ name: string; given: number }>;
};
export type GivenRides = { from: string; include_calendar: boolean; rides: GivenRide[] };
/** GET /api/admin/dashboard-widgets/by-driver: Statistik „Fahrten nach Fahrer“ */
type RideSum = { count: number; sum: number; ahead: number; unpriced: number };
/** partner/own/former (früherer Mitarbeiter) = unsere, fremd = abgegeben; ohne Fahrer: none = schon gefahren, open = steht noch an */
export type DriverSum = RideSum & { key: string; name: string; kind: 'partner' | 'own' | 'former' | 'fremd' | 'unknown' | 'none' | 'open' };
export type DriverRole = 'own' | 'former' | 'fremd';
export type DriverSums = { first: string | null; own: RideSum; given: RideSum; drivers: DriverSum[] };
/** amount = Anteil dieses Fahrers am Preis; leg = er fährt nur die Hinfahrt oder nur die Rückfahrt (Abholzeit back) */
export type DriverRide = Omit<GivenRide, 'given' | 'firms'> & { amount: number; back: string | null; leg: 'out' | 'back' | null };
