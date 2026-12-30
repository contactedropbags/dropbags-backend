const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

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

const supabase = require("../src/config/supabase");
const lockerService = require("../src/services/lockerService");
const bookingService = require("../src/services/bookingService");
const devResetService = require("../src/services/devResetService");
const adminLotService = require("../src/services/adminLotService");
const mockKeynius = require("../src/services/keynius/providers/mockKeyniusProvider");

const ROOT = path.resolve(__dirname, "..");

// ---------------------------------------------------------------------------
// 1.2 — Migrations SQL complètes (000 à 006)
// ---------------------------------------------------------------------------
test("1.2 - Les migrations 000 et 006 existent et couvrent les tables, bigint, gist et RPC", () => {
  const m000 = fs.readFileSync(path.join(ROOT, "migrations/000_init_core_tables.sql"), "utf8");
  const m006 = fs.readFileSync(path.join(ROOT, "migrations/006_lot1_locker_inventory_and_holds.sql"), "utf8");

  assert.match(m000, /create table if not exists public\.bookings/i);
  assert.match(m000, /create table if not exists public\.stripe_webhook_events/i);
  assert.match(m000, /create table if not exists public\.access_logs/i);
  assert.match(m000, /booking_id bigint references public\.bookings\(id\)/i);

  assert.match(m006, /create extension if not exists btree_gist/i);
  assert.match(m006, /exclude using gist/i);
  assert.match(m006, /reserve_available_locker/i);
  assert.match(m006, /for update of l skip locked/i);
  assert.match(m006, /release_expired_booking_holds/i);
  assert.match(m006, /release_locker_by_id/i);
});

// ---------------------------------------------------------------------------
// 1.4 — Suppression des 3 limites codées en dur (TOTAL_LOCKERS = 28)
// ---------------------------------------------------------------------------
test("1.4 - Aucune constante TOTAL_LOCKERS = 28 ne subsiste dans le code", () => {
  const files = [
    "src/services/lockerService.js",
    "src/services/keynius/providers/mockKeyniusProvider.js",
    "src/services/devResetService.js",
  ];
  for (const rel of files) {
    const content = fs.readFileSync(path.join(ROOT, rel), "utf8");
    assert.equal(content.includes("TOTAL_LOCKERS"), false, `TOTAL_LOCKERS encore présent dans ${rel}`);
  }
});

test("1.4 - mockKeyniusProvider gère un nombre dynamique et des identifiants arbitraires", async () => {
  mockKeynius.resetAll();
  assert.equal(mockKeynius.getAllLockerStatuses().length, 0);

  // Enregistrement de 35 casiers (au-delà de l'ancienne limite de 28)
  const dynamicList = Array.from({ length: 35 }, (_, i) => ({ number: `L${String(i + 1).padStart(2, "0")}` }));
  mockKeynius.registerLockers(dynamicList);
  assert.equal(mockKeynius.getAllLockerStatuses().length, 35);

  const openRes = await mockKeynius.openLocker("L35");
  assert.equal(openRes.success, true);
  assert.equal(openRes.data.lockerNumber, "L35");
  assert.equal(mockKeynius.getLockerStatus("L35").status, "OPEN");

  // Rejet d'un identifiant vide
  const emptyRes = await mockKeynius.openLocker("");
  assert.equal(emptyRes.success, false);
  assert.equal(emptyRes.error, "LOCKER_NOT_FOUND");

  mockKeynius.resetAll();
});

test("1.4 - devResetService libère dynamiquement les casiers liés aux bookings dev-test", async () => {
  const origFrom = supabase.from;
  const origRpc = supabase.rpc;
  const releasedIds = [];

  supabase.from = (table) => {
    assert.equal(table, "bookings");
    return {
      select: () => ({
        like: async () => ({
          data: [
            { id: 101, locker_id: "11111111-1111-4111-8111-111111111111", locker_number: "L01" },
            { id: 102, locker_id: "22222222-2222-4222-8222-222222222222", locker_number: "XL02" },
          ],
          error: null,
        }),
      }),
      delete: () => ({
        like: async () => ({ error: null, count: 2 }),
      }),
    };
  };

  supabase.rpc = async (fn, params) => {
    if (fn === "release_locker_by_id") {
      releasedIds.push(params.p_locker_id);
      return { data: true, error: null };
    }
    return { data: null, error: null };
  };

  try {
    const res = await devResetService.resetDevEnvironment();
    assert.equal(res.success, true);
    assert.equal(res.deletedBookings, 2);
    assert.deepEqual(releasedIds, [
      "11111111-1111-4111-8111-111111111111",
      "22222222-2222-4222-8222-222222222222",
    ]);
  } finally {
    supabase.from = origFrom;
    supabase.rpc = origRpc;
  }
});

// ---------------------------------------------------------------------------
// 1.3, 1.5, 1.6, 1.7 — Attribution transactionnelle, concurrence & blocages
// ---------------------------------------------------------------------------
test("1.6 - hasPeriodOverlap détecte les chevauchements et autorise les créneaux contigus", () => {
  assert.equal(
    lockerService.hasPeriodOverlap(
      "2026-12-31T10:00:00Z",
      "2026-12-31T14:00:00Z",
      "2026-12-31T13:00:00Z",
      "2026-12-31T16:00:00Z"
    ),
    true
  );
  // Créneaux contigus [10h, 14h) et [14h, 18h) : pas de chevauchement
  assert.equal(
    lockerService.hasPeriodOverlap(
      "2026-12-31T10:00:00Z",
      "2026-12-31T14:00:00Z",
      "2026-12-31T14:00:00Z",
      "2026-12-31T18:00:00Z"
    ),
    false
  );
});

test("1.3 / 1.5 / 1.7 - Deux réservations concurrentes sur le dernier casier : une seule attribution + hold_expires_at", async () => {
  const origRpc = supabase.rpc;
  const origFrom = supabase.from;

  const siteId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const lockerId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
  let lastLockerAvailable = true;
  const insertedPayloads = [];

  supabase.rpc = async (fn, params) => {
    if (fn === "reserve_available_locker") {
      if (!lastLockerAvailable) {
        return { data: [], error: null };
      }
      lastLockerAvailable = false;
      assert.equal(params.p_site_id, siteId);
      assert.equal(params.p_size_code, "L");
      assert.ok(params.p_hold_expires_at);
      return {
        data: [{ locker_id: lockerId, locker_number: "L01", site_id: siteId, size_code: "L" }],
        error: null,
      };
    }
    return { data: null, error: null };
  };

  supabase.from = (table) => {
    assert.equal(table, "bookings");
    return {
      insert: (rows) => {
        insertedPayloads.push(rows[0]);
        return {
          select: () => ({
            single: async () => ({ data: { id: 500 + insertedPayloads.length, ...rows[0] }, error: null }),
          }),
        };
      },
    };
  };

  try {
    const [res1, res2] = await Promise.all([
      bookingService.createBookingWithLockerHold({
        siteId,
        sizeCode: "L",
        startsAt: "2026-12-31T10:00:00Z",
        endsAt: "2026-12-31T14:00:00Z",
        email: "client1@dropbags.test",
      }),
      bookingService.createBookingWithLockerHold({
        siteId,
        sizeCode: "L",
        startsAt: "2026-12-31T11:00:00Z",
        endsAt: "2026-12-31T15:00:00Z",
        email: "client2@dropbags.test",
      }),
    ]);

    const successes = [res1, res2].filter((r) => r.success);
    const failures = [res1, res2].filter((r) => r.error === "NO_LOCKER_AVAILABLE");
    assert.equal(successes.length, 1);
    assert.equal(failures.length, 1);

    const winner = successes[0].booking;
    assert.equal(winner.site_id, siteId);
    assert.equal(winner.locker_id, lockerId);
    assert.equal(winner.locker_number, "L01");
    assert.equal(winner.status, "pending_payment");
    assert.ok(winner.hold_expires_at);
  } finally {
    supabase.rpc = origRpc;
    supabase.from = origFrom;
  }
});

test("1.6 / 1.7 - En cas de conflit PostgreSQL 23P01, le casier est automatiquement relâché", async () => {
  const origRpc = supabase.rpc;
  const origFrom = supabase.from;

  const siteId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const lockerId = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
  let releasedLockerId = null;

  supabase.rpc = async (fn, params) => {
    if (fn === "reserve_available_locker") {
      return {
        data: [{ locker_id: lockerId, locker_number: "L02", site_id: siteId, size_code: "L" }],
        error: null,
      };
    }
    if (fn === "release_locker_by_id") {
      releasedLockerId = params.p_locker_id;
      return { data: true, error: null };
    }
    if (fn === "release_expired_booking_holds") {
      return { data: 3, error: null };
    }
    return { data: null, error: null };
  };

  supabase.from = () => ({
    insert: () => ({
      select: () => ({
        single: async () => ({
          data: null,
          error: { code: "23P01", message: "conflicting key value violates exclusion constraint" },
        }),
      }),
    }),
  });

  try {
    const conflictRes = await bookingService.createBookingWithLockerHold({
      siteId,
      sizeCode: "L",
      startsAt: "2026-12-31T10:00:00Z",
      endsAt: "2026-12-31T14:00:00Z",
      email: "client@dropbags.test",
    });
    assert.equal(conflictRes.error, "LOCKER_PERIOD_CONFLICT");
    assert.equal(releasedLockerId, lockerId);

    const expiredRes = await bookingService.releaseExpiredBookingHolds();
    assert.deepEqual(expiredRes, { released: 3 });
  } finally {
    supabase.rpc = origRpc;
    supabase.from = origFrom;
  }
});

// ---------------------------------------------------------------------------
// 1.8 — Protection des casiers réservés contre les modifications admin
// ---------------------------------------------------------------------------
test("1.8 - saveSiteLayout bloque la suppression ou le changement de taille d'un casier réservé", async () => {
  const origFrom = supabase.from;
  const siteId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const lockerId = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";

  supabase.from = (table) => {
    if (table === "walls") {
      return {
        select: () => ({
          eq: () => ({
            limit: async () => ({ data: [{ id: "wall-1", site_id: siteId, name: "Mur", columns: 4, rows: 4, depth: 800 }] }),
          }),
        }),
      };
    }
    if (table === "locker_types") {
      return {
        select: async () => ({
          data: [
            { id: "type_L", code: "L", dimensions: { width: 500, height: 700, depth: 700 } },
            { id: "type_XL", code: "XL", dimensions: { width: 700, height: 1000, depth: 800 } },
          ],
        }),
      };
    }
    if (table === "lockers") {
      return {
        select: () => ({
          eq: async () => ({
            data: [
              {
                id: lockerId,
                site_id: siteId,
                number: "L01",
                status: "reserved",
                current_booking_id: null,
                commercial: { typeId: "type_L", bookable: true },
              },
            ],
          }),
        }),
      };
    }
    if (table === "bookings") {
      return {
        select: () => ({
          in: () => ({
            in: async () => ({
              data: [
                {
                  id: 777,
                  locker_id: lockerId,
                  status: "confirmed",
                  hold_expires_at: null,
                },
              ],
              error: null,
            }),
          }),
        }),
      };
    }
    return { insert: async () => ({ error: null }) };
  };

  try {
    // 1) Tentative de suppression du casier réservé (grille vide)
    await assert.rejects(
      () => adminLotService.saveSiteLayout(siteId, [], { email: "admin@dropbags.test", role: "admin" }),
      (err) => err.code === "LOCKER_HAS_ACTIVE_BOOKING" && err.statusCode === 409
    );

    // 2) Tentative de changement de taille L -> XL sur un casier réservé
    await assert.rejects(
      () =>
        adminLotService.saveSiteLayout(
          siteId,
          [{ lockerId, typeCode: "XL", col: 1, row: 1, number: "L01" }],
          { email: "admin@dropbags.test", role: "admin" }
        ),
      (err) => err.code === "LOCKER_HAS_ACTIVE_BOOKING" && err.statusCode === 409
    );
  } finally {
    supabase.from = origFrom;
  }
});

test("1.8 - updateLockerById refuse maintenance/désactivation sur casier réservé mais autorise modification technique", async () => {
  const origFrom = supabase.from;
  const lockerId = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";

  supabase.from = (table) => {
    if (table === "lockers") {
      return {
        select: () => ({
          eq: () => ({
            single: async () => ({
              data: {
                id: lockerId,
                site_id: "site-1",
                number: "XL01",
                status: "occupied",
                current_booking_id: 888,
                commercial: { typeId: "type_XL", bookable: true },
                technical: { firmware: "1.0.0" },
              },
              error: null,
            }),
          }),
        }),
        update: (patch) => ({
          eq: () => ({
            select: () => ({
              single: async () => ({
                data: {
                  id: lockerId,
                  site_id: "site-1",
                  number: "XL01",
                  status: "occupied",
                  physical: {},
                  commercial: { typeId: "type_XL", bookable: true },
                  technical: patch.technical || { firmware: "1.0.0" },
                  visual: {},
                },
                error: null,
              }),
            }),
          }),
        }),
      };
    }
    if (table === "bookings") {
      return {
        select: () => ({
          in: () => ({
            in: async () => ({
              data: [{ id: 888, locker_id: lockerId, status: "active", hold_expires_at: null }],
              error: null,
            }),
          }),
        }),
      };
    }
    return { insert: async () => ({ error: null }) };
  };

  try {
    // Passage en maintenance interdit
    await assert.rejects(
      () =>
        adminLotService.updateLockerById(
          lockerId,
          { status: "maintenance" },
          { email: "admin@dropbags.test", role: "admin" }
        ),
      (err) => err.code === "LOCKER_HAS_ACTIVE_BOOKING" && err.statusCode === 409
    );

    // Désactivation commerciale (bookable: false) interdite
    await assert.rejects(
      () =>
        adminLotService.updateLockerById(
          lockerId,
          { commercial: { typeId: "type_XL", bookable: false } },
          { email: "admin@dropbags.test", role: "admin" }
        ),
      (err) => err.code === "LOCKER_HAS_ACTIVE_BOOKING" && err.statusCode === 409
    );

    // Mise à jour technique non bloquante autorisée
    const ok = await adminLotService.updateLockerById(
      lockerId,
      { technical: { firmware: "1.1.0" } },
      { email: "admin@dropbags.test", role: "admin" }
    );
    assert.equal(ok.technical.firmware, "1.1.0");
  } finally {
    supabase.from = origFrom;
  }
});
