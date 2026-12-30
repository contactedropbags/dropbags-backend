const test = require("node:test");
const assert = require("node:assert/strict");
const { PassThrough } = require("node:stream");

// Environnement de test strictement hors ligne
process.env.NODE_ENV = "test";
process.env.SUPABASE_URL = "http://127.0.0.1:1";
process.env.SUPABASE_SERVICE_KEY = "dummy_service_key_for_offline_tests";
process.env.SUPABASE_ANON_KEY = "dummy_anon_key_for_offline_tests";
process.env.STRIPE_SECRET_KEY = "sk_test_dummy_secret_key_never_logged";
process.env.STRIPE_WEBHOOK_SECRET = "whsec_dummy_webhook_secret";
process.env.API_KEY = "dummy_terminal_api_key_never_logged";
process.env.RESEND_API_KEY = "re_dummy_resend_key";
delete process.env.ACCESS_CONTROL_PROVIDER;
delete process.env.KEYNIUS_PROVIDER;
delete process.env.SMS_ENABLED;

const express = require("express");
const supabase = require("../src/config/supabase");
const pricingService = require("../src/services/pricingService");
const publicSiteRoutes = require("../src/routes/publicSiteRoutes");
const adminRoutes = require("../src/routes/adminRoutes");

function invokeExpress(app, { method, url, headers = {}, body = null }) {
  return new Promise((resolve, reject) => {
    const req = new PassThrough();
    req.method = method;
    req.url = url;
    req.headers = { ...headers };
    if (body !== null) {
      const payload = typeof body === "string" ? body : JSON.stringify(body);
      req.headers["content-type"] = req.headers["content-type"] || "application/json";
      req.headers["content-length"] = String(Buffer.byteLength(payload));
      req.write(payload);
    }
    req.end();

    let statusCode = 200;
    let settled = false;
    const finish = (responseBody) => {
      if (settled) return;
      settled = true;
      resolve({ status: statusCode, body: responseBody });
    };

    const res = {
      statusCode: 200,
      headersSent: false,
      status(code) { statusCode = code; this.statusCode = code; return this; },
      json(data) { this.headersSent = true; finish(data); return this; },
      send(data) { this.headersSent = true; finish(data); return this; },
      end(data) { this.headersSent = true; finish(data || ""); return this; },
      set() { return this; },
      setHeader() {},
      getHeader() {},
      get() {},
      header() { return this; },
      type() { return this; },
    };

    app.handle(req, res, (err) => {
      if (err) return reject(err);
      finish({ notFound: true });
    });
  });
}

// ---------------------------------------------------------------------------
// 2.1 / 2.2 — Validation de la configuration tarifaire (fixed & packages)
// ---------------------------------------------------------------------------
test("2.1 / 2.2 - validateSitePricingPayload valide fixed et packages sans tarif codé en dur", () => {
  const fixed = pricingService.validateSitePricingPayload({
    sizeCode: "L",
    pricingMode: "fixed",
    fixedPriceCents: 900,
    fixedDurationHours: 24,
  });
  assert.equal(fixed.size_code, "L");
  assert.equal(fixed.pricing_mode, "fixed");
  assert.equal(fixed.fixed_price_cents, 900);
  assert.equal(fixed.fixed_duration_hours, 24);
  assert.equal(fixed.package_4h_cents, null);

  const pkg = pricingService.validateSitePricingPayload({
    sizeCode: "xl",
    pricingMode: "packages",
    package2hCents: 400,
    package4hCents: 600,
    package6hCents: 1000,
    package24hCents: 1200,
    overtimeGraceMinutes: 10,
    overtimeHourlyCents: 200,
    maxDurationHours: 72,
  });
  assert.equal(pkg.size_code, "XL");
  assert.equal(pkg.package_2h_cents, 400);
  assert.equal(pkg.package_4h_cents, 600);
  assert.equal(pkg.package_6h_cents, 1000);
  assert.equal(pkg.package_24h_cents, 1200);
  assert.equal(pkg.overtime_grace_minutes, 10);
  assert.equal(pkg.overtime_hourly_cents, 200);
  assert.equal(pkg.max_duration_hours, 72);
  assert.equal(pkg.fixed_price_cents, null);

  // Rejet si durée fixe non fournie (ne tranche aucune durée commerciale par défaut)
  assert.throws(
    () =>
      pricingService.validateSitePricingPayload({
        sizeCode: "L",
        pricingMode: "fixed",
        fixedPriceCents: 900,
      }),
    (err) => err.code === "FIXED_DURATION_REQUIRED"
  );

  // Rejet si aucun forfait configuré en mode packages
  assert.throws(
    () =>
      pricingService.validateSitePricingPayload({
        sizeCode: "M",
        pricingMode: "packages",
      }),
    (err) => err.code === "PACKAGE_PRICE_REQUIRED"
  );
});

// ---------------------------------------------------------------------------
// 2.4 — Validation stricte des coordonnées client
// ---------------------------------------------------------------------------
test("2.4 - validateCustomerInfo accepte les numéros internationaux (E.164) et valide strictement les emails", () => {
  const cases = [
    { input: "06 12 34 56 78", expected: "+33612345678" },
    { input: "+44 7911 123456", expected: "+447911123456" },
    { input: "+1 (415) 555-2671", expected: "+14155552671" },
    { input: "0049 151 23456789", expected: "+4915123456789" },
    { input: "+81 90-1234-5678", expected: "+819012345678" },
  ];

  for (const c of cases) {
    const ok = pricingService.validateCustomerInfo({
      firstName: "  Alice ",
      lastName: " Martin ",
      email: "Alice.Martin@Example.com",
      phone: c.input,
    });
    assert.equal(ok.valid, true, `Numéro rejeté à tort : ${c.input}`);
    assert.equal(ok.normalized.phone, c.expected);
  }

  // Rejet emails malformés (double point, sans TLD, espace) et numéros invalides
  for (const badEmail of ["not-an-email", "a..b@test.com", "a@localhost", "a b@test.com"]) {
    const res = pricingService.validateCustomerInfo({
      firstName: "Alice",
      lastName: "Martin",
      email: badEmail,
      phone: "+447911123456",
    });
    assert.equal(res.valid, false, `Email accepté à tort : ${badEmail}`);
    assert.equal(res.errors[0].code, "INVALID_EMAIL");
  }

  const badPhone = pricingService.validateCustomerInfo({
    firstName: "Alice",
    lastName: "Martin",
    email: "alice@example.com",
    phone: "12345",
  });
  assert.equal(badPhone.valid, false);
  assert.equal(badPhone.errors[0].code, "INVALID_PHONE");
});

// ---------------------------------------------------------------------------
// 2.5 — Gestion des dates, heures et fuseaux horaires
// ---------------------------------------------------------------------------
test("2.5 - resolveReservationWindow convertit Europe/Paris (hiver CET +1 / été CEST +2) en UTC", () => {
  // Hiver : 15 janvier 2027 10:00 Europe/Paris = 09:00 UTC
  const winter = pricingService.resolveReservationWindow({
    arrivalDate: "2027-01-15",
    arrivalTime: "10:00",
    timezone: "Europe/Paris",
    durationHours: 4,
  });
  assert.equal(winter.startsAt, "2027-01-15T09:00:00.000Z");
  assert.equal(winter.endsAt, "2027-01-15T13:00:00.000Z");

  // Été : 15 juillet 2027 10:00 Europe/Paris = 08:00 UTC
  const summer = pricingService.resolveReservationWindow({
    arrivalDate: "2027-07-15",
    arrivalTime: "10:00",
    timezone: "Europe/Paris",
    durationHours: 6,
  });
  assert.equal(summer.startsAt, "2027-07-15T08:00:00.000Z");
  assert.equal(summer.endsAt, "2027-07-15T14:00:00.000Z");

  // Rejet date calendaire impossible
  assert.throws(
    () =>
      pricingService.resolveReservationWindow({
        arrivalDate: "2027-02-30",
        arrivalTime: "10:00",
        timezone: "Europe/Paris",
        durationHours: 4,
      }),
    (err) => err.code === "INVALID_DATE_TIME"
  );
});

// ---------------------------------------------------------------------------
// 2.3 / 2.6 / 2.7 — Calcul côté serveur, tailles par site et snapshot immuable
// ---------------------------------------------------------------------------
test("2.3 / 2.6 / 2.7 - calculateQuote applique le tarif configuré et produit un pricingSnapshot immuable", () => {
  const site = {
    id: "11111111-1111-4111-8111-111111111111",
    status: "online",
    timezone: "Europe/Paris",
    currency: "EUR",
    locker_type_ids: ["type_L", "type_XL"],
  };

  // Taille S non activée sur ce site
  assert.throws(
    () =>
      pricingService.calculateQuote({
        site,
        pricingConfig: { enabled: true, pricing_mode: "fixed", fixed_price_cents: 500, fixed_duration_hours: 24 },
        sizeCode: "S",
        startsAt: "2027-01-15T10:00:00Z",
      }),
    (err) => err.code === "SIZE_NOT_AVAILABLE_ON_SITE"
  );

  // Mode packages : forfait 6h sur XL
  const q1 = pricingService.calculateQuote({
    site,
    pricingConfig: {
      id: "cfg-1",
      enabled: true,
      pricing_mode: "packages",
      currency: "EUR",
      package_4h_cents: 600,
      package_6h_cents: 800,
      package_24h_cents: 1200,
    },
    sizeCode: "XL",
    formula: "6h",
    arrivalDate: "2027-01-15",
    arrivalTime: "10:00",
  });

  assert.equal(q1.amountCents, 800);
  assert.equal(q1.durationHours, 6);
  assert.equal(q1.formula, "6h");
  assert.equal(q1.pricingSnapshot.amountCents, 800);
  assert.equal(q1.pricingSnapshot.formula, "6h");
  assert.equal(q1.pricingSnapshot.sizeCode, "XL");
});

// ---------------------------------------------------------------------------
// 2.8 / 2.9 / 2.10 / 2.11 — Routes publiques + protection route admin pricing
// ---------------------------------------------------------------------------
test("2.8 / 2.9 / 2.10 / 2.11 - API publiques sites, disponibilités, devis et réservation provisoire", async () => {
  const origFrom = supabase.from;
  const origRpc = supabase.rpc;

  const siteId = "11111111-1111-4111-8111-111111111111";
  const locker1 = "22222222-2222-4222-8222-222222222222";
  const locker2 = "33333333-3333-4333-8333-333333333333";

  let currentPriceCents = 900;
  const savedBookings = [];

  supabase.rpc = async (fn, params) => {
    if (fn === "release_expired_booking_holds") {
      return { data: 0, error: null };
    }
    if (fn === "reserve_available_locker") {
      return {
        data: [{ locker_id: locker1, locker_number: "L01", site_id: params.p_site_id, size_code: params.p_size_code }],
        error: null,
      };
    }
    return { data: null, error: null };
  };

  supabase.from = (table) => {
    if (table === "sites") {
      const siteRow = {
        id: siteId,
        name: "DropBags Gare",
        city: "Paris",
        address: "1 rue Test",
        status: "online",
        lat: 48.85,
        lng: 2.35,
        timezone: "Europe/Paris",
        currency: "EUR",
        opening_hours: { always: true },
        locker_type_ids: ["type_L", "type_XL"],
      };
      return {
        select: () => ({
          eq: () => ({
            order: async () => ({ data: [siteRow], error: null }),
            maybeSingle: async () => ({ data: siteRow, error: null }),
          }),
        }),
      };
    }
    if (table === "site_pricing") {
      const row = {
        id: "sp-L",
        site_id: siteId,
        size_code: "L",
        enabled: true,
        pricing_mode: "fixed",
        currency: "EUR",
        fixed_price_cents: currentPriceCents,
        fixed_duration_hours: 24,
      };
      return {
        select: () => ({
          in: () => ({
            eq: async () => ({ data: [row], error: null }),
          }),
          eq: () => ({
            eq: () => ({
              maybeSingle: async () => ({ data: row, error: null }),
            }),
            order: async () => ({ data: [row], error: null }),
          }),
        }),
      };
    }
    if (table === "lockers") {
      return {
        select: () => ({
          eq: async () => ({
            data: [
              { id: locker1, site_id: siteId, number: "L01", status: "available", commercial: { typeId: "type_L", bookable: true } },
              { id: locker2, site_id: siteId, number: "L02", status: "maintenance", commercial: { typeId: "type_L", bookable: true } },
            ],
            error: null,
          }),
        }),
      };
    }
    if (table === "bookings") {
      return {
        select: () => ({
          in: () => ({
            in: async () => ({ data: [], error: null }),
          }),
        }),
        insert: (rows) => {
          const created = { id: 1000 + savedBookings.length, ...rows[0] };
          savedBookings.push(created);
          return {
            select: () => ({
              single: async () => ({ data: created, error: null }),
            }),
          };
        },
      };
    }
    return { select: async () => ({ data: [], error: null }) };
  };

  try {
    const app = express();
    app.use(express.json());
    app.use("/api", publicSiteRoutes);

    // 2.8 GET /api/sites
    const sitesRes = await invokeExpress(app, { method: "GET", url: "/api/sites" });
    assert.equal(sitesRes.status, 200);
    assert.equal(sitesRes.body.sites.length, 1);
    assert.equal(sitesRes.body.sites[0].pricing[0].fixedPriceCents, 900);

    // 2.9 GET /api/sites/:siteId/availability (L02 en maintenance -> 1 seul casier L disponible)
    const availRes = await invokeExpress(app, {
      method: "GET",
      url: `/api/sites/${siteId}/availability?arrivalDate=2027-01-20&arrivalTime=10:00&sizeCode=L`,
    });
    assert.equal(availRes.status, 200);
    assert.equal(availRes.body.sizes[0].sizeCode, "L");
    assert.equal(availRes.body.sizes[0].availableCount, 1);
    assert.equal(availRes.body.sizes[0].available, true);

    // 2.10 POST /api/quotes
    const quoteRes = await invokeExpress(app, {
      method: "POST",
      url: "/api/quotes",
      body: { siteId, sizeCode: "L", arrivalDate: "2027-01-20", arrivalTime: "10:00" },
    });
    assert.equal(quoteRes.status, 200);
    assert.equal(quoteRes.body.quote.amountCents, 900);
    assert.equal(quoteRes.body.availability.available, true);

    // 2.11 POST /api/reservations — rejet coordonnées invalides (400)
    const badCustomer = await invokeExpress(app, {
      method: "POST",
      url: "/api/reservations",
      body: { siteId, sizeCode: "L", arrivalDate: "2027-01-20", arrivalTime: "10:00", email: "bad" },
    });
    assert.equal(badCustomer.status, 400);
    assert.equal(badCustomer.body.error, "INVALID_CUSTOMER_INFO");

    // 2.11 POST /api/reservations — création à 900 centimes
    const r1 = await invokeExpress(app, {
      method: "POST",
      url: "/api/reservations",
      body: {
        siteId,
        sizeCode: "L",
        arrivalDate: "2027-01-20",
        arrivalTime: "10:00",
        firstName: "Jean",
        lastName: "Dupont",
        email: "jean@dropbags.test",
        phone: "0612345678",
      },
    });
    assert.equal(r1.status, 201);
    assert.equal(r1.body.reservation.amountCents, 900);
    assert.equal(r1.body.reservation.pricingSnapshot.amountCents, 900);
    assert.equal(r1.body.reservation.status, "pending_payment");

    // Changement de tarif dans le back-office : 900 -> 1100 centimes
    currentPriceCents = 1100;

    // Nouvelle réservation r2 prend 1100 centimes immédiatement, r1 reste figée à 900
    const r2 = await invokeExpress(app, {
      method: "POST",
      url: "/api/reservations",
      body: {
        siteId,
        sizeCode: "L",
        arrivalDate: "2027-01-25",
        arrivalTime: "10:00",
        firstName: "Claire",
        lastName: "Durand",
        email: "claire@dropbags.test",
        phone: "0698765432",
      },
    });
    assert.equal(r2.status, 201);
    assert.equal(r2.body.reservation.amountCents, 1100);
    assert.equal(savedBookings[0].amount_cents, 900);
    assert.equal(savedBookings[0].pricing_snapshot.amountCents, 900);
    assert.equal(savedBookings[1].amount_cents, 1100);
  } finally {
    supabase.from = origFrom;
    supabase.rpc = origRpc;
  }
});

test("2.1 - PUT /api/admin/sites/:id/pricing/:sizeCode est réservé aux rôles admin/super_admin", async () => {
  const viewerApp = express();
  viewerApp.use(express.json());
  viewerApp.use("/api/admin", (req, res, next) => {
    req.adminUser = { id: "u-v", email: "viewer@dropbags.test", role: "viewer" };
    next();
  }, adminRoutes);

  const res = await invokeExpress(viewerApp, {
    method: "PUT",
    url: "/api/admin/sites/11111111-1111-4111-8111-111111111111/pricing/L",
    body: { pricingMode: "fixed", fixedPriceCents: 900, fixedDurationHours: 24 },
  });
  assert.equal(res.status, 403);
  assert.equal(res.body.error, "ADMIN_ROLE_FORBIDDEN");
});

// ---------------------------------------------------------------------------
// LOT 2 (Finalisation) — Forfait 2h, dépassements 10 min / 2 €/h / 24h / 48h / 72h, mode fixe & unclaimed
// ---------------------------------------------------------------------------
test("2.2 - Forfait 2h calculé côté serveur avec conservation des règles dans pricingSnapshot", () => {
  const site = {
    id: "11111111-1111-4111-8111-111111111111",
    status: "online",
    timezone: "Europe/Paris",
    currency: "EUR",
    locker_type_ids: ["type_S", "type_M", "type_L", "type_XL"],
  };

  const quote2h = pricingService.calculateQuote({
    site,
    pricingConfig: {
      id: "sp-2h",
      enabled: true,
      pricing_mode: "packages",
      currency: "EUR",
      package_2h_cents: 400,
      package_4h_cents: 600,
      package_6h_cents: 1000,
      package_24h_cents: 1200,
      overtime_grace_minutes: 10,
      overtime_hourly_cents: 200,
      max_duration_hours: 72,
    },
    sizeCode: "M",
    formula: "2h",
    startsAt: "2027-01-15T10:00:00.000Z",
  });

  assert.equal(quote2h.formula, "2h");
  assert.equal(quote2h.durationHours, 2);
  assert.equal(quote2h.amountCents, 400);
  assert.equal(quote2h.endsAt, "2027-01-15T12:00:00.000Z");
  assert.equal(quote2h.pricingSnapshot.overtimeGraceMinutes, 10);
  assert.equal(quote2h.pricingSnapshot.overtimeHourlyCents, 200);
  assert.equal(quote2h.pricingSnapshot.dailyCapCents, 1200);
  assert.equal(quote2h.pricingSnapshot.maxDurationHours, 72);
});

test("2.2 - Dépassements forfaitaires : tolérance 10 min, 11e min, plafond journalier, 24h, 25h, 48h, 72h et arrêt > 72h", () => {
  // Exemple exact : forfait XL 6h à 10 € (1000 c), plafond 24h à 12 € (1200 c), tolérance 10 min, 2 €/h (200 c), max 72h
  const snapshot = {
    version: 2,
    pricingMode: "packages",
    formula: "6h",
    durationHours: 6,
    amountCents: 1000,
    currency: "EUR",
    overtimeGraceMinutes: 10,
    overtimeHourlyCents: 200,
    dailyCapCents: 1200,
    maxDurationHours: 72,
  };

  const start = "2027-01-15T00:00:00.000Z";
  const addMin = (h, m = 0) => new Date(new Date(start).getTime() + (h * 60 + m) * 60 * 1000).toISOString();

  // 6 h 10 min : dans la tolérance -> 10 €
  const at6h10 = pricingService.calculateOvertimeCharge(snapshot, start, addMin(6, 10));
  assert.equal(at6h10.totalCents, 1000);
  assert.equal(at6h10.supplementCents, 0);
  assert.equal(at6h10.overtimeApplied, false);

  // 6 h 11 min : 1re heure entamée -> 10 € + 2 € = 12 €
  const at6h11 = pricingService.calculateOvertimeCharge(snapshot, start, addMin(6, 11));
  assert.equal(at6h11.totalCents, 1200);
  assert.equal(at6h11.supplementCents, 200);
  assert.equal(at6h11.overtimeApplied, true);

  // 24 h 00 min : plafonné au tarif journalier -> 12 €
  const at24h = pricingService.calculateOvertimeCharge(snapshot, start, addMin(24, 0));
  assert.equal(at24h.totalCents, 1200);

  // 25 h 00 min : Jour 1 (12 €) + 1h Jour 2 (2 €) -> 14 €
  const at25h = pricingService.calculateOvertimeCharge(snapshot, start, addMin(25, 0));
  assert.equal(at25h.totalCents, 1400);
  assert.equal(at25h.supplementCents, 400);

  // 48 h 00 min : Jour 1 (12 €) + Jour 2 (12 €) -> 24 €
  const at48h = pricingService.calculateOvertimeCharge(snapshot, start, addMin(48, 0));
  assert.equal(at48h.totalCents, 2400);

  // 49 h 00 min : Jour 1 + Jour 2 (24 €) + 1h Jour 3 (2 €) -> 26 €
  const at49h = pricingService.calculateOvertimeCharge(snapshot, start, addMin(49, 0));
  assert.equal(at49h.totalCents, 2600);

  // 72 h 00 min : 3 journées plafonnées -> 36 €
  const at72h = pricingService.calculateOvertimeCharge(snapshot, start, addMin(72, 0));
  assert.equal(at72h.totalCents, 3600);
  assert.equal(at72h.exceedsMaxDuration, false);
  assert.equal(at72h.billingStopped, false);

  // 72 h 01 min et 96 h : arrêt de la facturation à 36 € + passage recommandé à unclaimed
  const at72h01 = pricingService.calculateOvertimeCharge(snapshot, start, addMin(72, 1));
  assert.equal(at72h01.totalCents, 3600);
  assert.equal(at72h01.exceedsMaxDuration, true);
  assert.equal(at72h01.billingStopped, true);
  assert.equal(at72h01.recommendedStatus, "unclaimed");

  const at96h = pricingService.calculateOvertimeCharge(snapshot, start, addMin(96, 0));
  assert.equal(at96h.totalCents, 3600);
  assert.equal(at96h.recommendedStatus, "unclaimed");
});

test("2.2 - Mode fixe : aucune tarification horaire supplémentaire appliquée", () => {
  const fixedSnapshot = {
    version: 2,
    pricingMode: "fixed",
    formula: "fixed",
    durationHours: 24,
    amountCents: 900,
    currency: "EUR",
    maxDurationHours: 72,
  };

  const start = "2027-01-15T00:00:00.000Z";
  const at30h = pricingService.calculateOvertimeCharge(fixedSnapshot, start, "2027-01-16T06:00:00.000Z");
  assert.equal(at30h.totalCents, 900);
  assert.equal(at30h.supplementCents, 0);
  assert.equal(at30h.overtimeApplied, false);
  assert.equal(at30h.exceedsMaxDuration, false);

  const at80h = pricingService.calculateOvertimeCharge(fixedSnapshot, start, "2027-01-18T08:00:00.000Z");
  assert.equal(at80h.totalCents, 900);
  assert.equal(at80h.supplementCents, 0);
  assert.equal(at80h.exceedsMaxDuration, true);
  assert.equal(at80h.recommendedStatus, "unclaimed");
});

test("2.3 - Workflow unclaimed : alerte admin, casier bloqué, remise en dispo uniquement après confirmation admin", async () => {
  const bookingService = require("../src/services/bookingService");
  const origFrom = supabase.from;

  const bookingId = 901;
  const siteId = "11111111-1111-4111-8111-111111111111";
  const lockerId = "22222222-2222-4222-8222-222222222222";
  let currentBooking = { id: bookingId, site_id: siteId, locker_id: lockerId, status: "active" };
  let lockerStatus = "occupied";
  const incidentsCreated = [];
  const activities = [];

  supabase.from = (table) => {
    if (table === "bookings") {
      return {
        select: () => ({
          eq: () => ({
            maybeSingle: async () => ({ data: currentBooking, error: null }),
          }),
        }),
        update: (patch) => {
          currentBooking = { ...currentBooking, ...patch };
          const chain = {
            eq: () => chain,
            select: () => ({
              single: async () => ({ data: currentBooking, error: null }),
            }),
          };
          return chain;
        },
      };
    }
    if (table === "lockers") {
      return {
        update: (patch) => {
          lockerStatus = patch.status;
          const chain = { eq: () => chain };
          return chain;
        },
      };
    }
    if (table === "incidents") {
      return {
        insert: async (rows) => {
          incidentsCreated.push(...rows);
          return { error: null };
        },
      };
    }
    if (table === "activity_events") {
      return {
        insert: async (rows) => {
          activities.push(...rows);
          return { error: null };
        },
      };
    }
    return { insert: async () => ({ error: null }) };
  };

  try {
    // 1. Passage en unclaimed -> casier passe à unclaimed + alerte incident créée
    const resUnclaimed = await bookingService.markBookingUnclaimed(bookingId);
    assert.equal(resUnclaimed.booking.status, "unclaimed");
    assert.ok(resUnclaimed.booking.unclaimed_at);
    assert.equal(lockerStatus, "unclaimed");
    assert.equal(incidentsCreated.length, 1);
    assert.equal(incidentsCreated[0].category, "unclaimed_luggage");
    assert.equal(incidentsCreated[0].severity, "high");

    // 2. Confirmation administrative du retrait -> historisation + casier remis à available
    const resRetrieved = await bookingService.confirmUnclaimedRetrieval(bookingId, {
      adminUser: { email: "ops@dropbags.test", role: "operator" },
      notes: "Bagage récupéré et stocké au local sécurisé",
    });
    assert.equal(resRetrieved.success, true);
    assert.equal(resRetrieved.booking.status, "completed");
    assert.equal(resRetrieved.booking.retrieved_by_admin_email, "ops@dropbags.test");
    assert.ok(resRetrieved.booking.retrieved_by_admin_at);
    assert.equal(lockerStatus, "available");
    assert.equal(activities.length, 2);
  } finally {
    supabase.from = origFrom;
  }
});
