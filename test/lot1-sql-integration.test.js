const test = require("node:test");
const assert = require("node:assert/strict");
const { Client, Pool } = require("pg");

const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL;
if (TEST_DATABASE_URL) {
  const parsed = new URL(TEST_DATABASE_URL);
  if (parsed.hostname !== "127.0.0.1" && parsed.hostname !== "localhost") {
    throw new Error(`Refus de sécurité : TEST_DATABASE_URL doit cibler localhost/127.0.0.1 (reçu: ${parsed.hostname})`);
  }
}
const skipReason = TEST_DATABASE_URL
  ? false
  : "TEST_DATABASE_URL non défini (exécuter via npm run test:sql sur base PostgreSQL locale isolée)";

async function withClient(fn) {
  const client = new Client({ connectionString: TEST_DATABASE_URL });
  await client.connect();
  try {
    return await fn(client);
  } finally {
    await client.end();
  }
}

test("SQL 1.1 — Schéma complet 000 à 006, contraintes et fonctions RPC présents", { skip: skipReason }, async () => {
  await withClient(async (client) => {
    const tablesRes = await client.query(`
      select table_name
      from information_schema.tables
      where table_schema = 'public'
    `);
    const tables = new Set(tablesRes.rows.map((r) => r.table_name));

    for (const expected of [
      "bookings",
      "stripe_webhook_events",
      "access_logs",
      "locker_types",
      "sites",
      "walls",
      "lockers",
      "pricing_rules",
      "equipment",
      "incidents",
      "maintenance_tasks",
      "activity_events",
      "notification_rules",
      "site_templates",
      "platform_config",
    ]) {
      assert.equal(tables.has(expected), true, `Table manquante: ${expected}`);
    }

    // Vérification de l'extension btree_gist
    const extRes = await client.query(
      `select extname from pg_extension where extname = 'btree_gist'`
    );
    assert.equal(extRes.rows.length, 1, "Extension btree_gist manquante");

    // Vérification des contraintes LOT 1
    const conRes = await client.query(`
      select conname
      from pg_constraint
      where conname in ('bookings_no_overlapping_locker_period', 'lockers_status_allowed_check')
    `);
    assert.equal(conRes.rows.length, 2, "Contraintes LOT 1 manquantes");

    // Vérification des 3 fonctions RPC
    const fnRes = await client.query(`
      select proname
      from pg_proc p
      join pg_namespace n on n.oid = p.pronamespace
      where n.nspname = 'public'
        and proname in ('reserve_available_locker', 'release_expired_booking_holds', 'release_locker_by_id')
    `);
    assert.equal(fnRes.rows.length, 3, "Fonctions RPC LOT 1 manquantes");

    // Vérification du type bigint sur access_logs.booking_id aligné sur bookings.id
    const colRes = await client.query(`
      select table_name, column_name, data_type
      from information_schema.columns
      where table_schema = 'public'
        and ((table_name = 'bookings' and column_name = 'id')
          or (table_name = 'access_logs' and column_name = 'booking_id')
          or (table_name = 'lockers' and column_name = 'current_booking_id'))
    `);
    for (const row of colRes.rows) {
      assert.equal(row.data_type, "bigint", `${row.table_name}.${row.column_name} doit être bigint`);
    }
  });
});

test("SQL 1.1 — Inventaire dynamique (> 28 casiers), multi-sites et filtrage statuts/tailles", { skip: skipReason }, async () => {
  await withClient(async (client) => {
    const { rows: [siteA] } = await client.query(
      `insert into public.sites (name, city) values ('Site Test A', 'Paris') returning id`
    );
    const { rows: [siteB] } = await client.query(
      `insert into public.sites (name, city) values ('Site Test B', 'Lyon') returning id`
    );

    // 35 casiers M sur Site A (> ancienne limite de 28) + 1 casier maintenance + 1 casier non bookable
    for (let i = 1; i <= 35; i++) {
      await client.query(
        `insert into public.lockers (site_id, number, status, physical, commercial, technical)
         values ($1, $2, 'available', '{}'::jsonb, '{"typeId":"type_M","bookable":true}'::jsonb, '{}'::jsonb)`,
        [siteA.id, `M${String(i).padStart(2, "0")}`]
      );
    }
    await client.query(
      `insert into public.lockers (site_id, number, status, physical, commercial, technical)
       values ($1, 'S01', 'maintenance', '{}'::jsonb, '{"typeId":"type_S","bookable":true}'::jsonb, '{}'::jsonb),
              ($1, 'S02', 'available', '{}'::jsonb, '{"typeId":"type_S","bookable":false}'::jsonb, '{}'::jsonb),
              ($2, 'L01', 'available', '{}'::jsonb, '{"typeId":"type_L","bookable":true}'::jsonb, '{}'::jsonb)`,
      [siteA.id, siteB.id]
    );

    // Aucun casier S réservable sur Site A (un en maintenance, un non bookable)
    const sRes = await client.query(
      `select * from public.reserve_available_locker($1, 'S', '2027-01-10T10:00:00Z', '2027-01-10T14:00:00Z', now() + interval '30 min', null)`,
      [siteA.id]
    );
    assert.equal(sRes.rows.length, 0);

    // Contrainte de statut invalide rejetée par PostgreSQL
    await assert.rejects(
      () =>
        client.query(
          `insert into public.lockers (site_id, number, status, physical, commercial, technical)
           values ($1, 'BAD01', 'statut_invalide', '{}'::jsonb, '{}'::jsonb, '{}'::jsonb)`,
          [siteA.id]
        ),
      (err) => err.code === "23514"
    );

    // Vérifier qu'on peut réserver un casier L sur Site B sans interférer avec Site A
    const lRes = await client.query(
      `select * from public.reserve_available_locker($1, 'L', '2027-01-10T10:00:00Z', '2027-01-10T14:00:00Z', now() + interval '30 min', null)`,
      [siteB.id]
    );
    assert.equal(lRes.rows.length, 1);
    assert.equal(lRes.rows[0].locker_number, "L01");
    assert.equal(lRes.rows[0].site_id, siteB.id);
  });
});

test("SQL 1.1 — FOR UPDATE SKIP LOCKED et concurrence sur 5 transactions simultanées", { skip: skipReason }, async () => {
  const pool = new Pool({ connectionString: TEST_DATABASE_URL, max: 10 });
  try {
    const { rows: [site] } = await pool.query(
      `insert into public.sites (name, city) values ('Site Concurrence', 'Marseille') returning id`
    );

    // A) Test FOR UPDATE SKIP LOCKED avec 2 casiers L (tx1 verrouille L01 sans commiter, tx2 saute sur L02)
    await pool.query(
      `insert into public.lockers (site_id, number, status, physical, commercial, technical)
       values ($1, 'L01', 'available', '{}'::jsonb, '{"typeId":"type_L","bookable":true}'::jsonb, '{}'::jsonb),
              ($1, 'L02', 'available', '{}'::jsonb, '{"typeId":"type_L","bookable":true}'::jsonb, '{}'::jsonb)`,
      [site.id]
    );

    const c1 = await pool.connect();
    const c2 = await pool.connect();
    try {
      await c1.query("BEGIN");
      const r1 = await c1.query(
        `select * from public.reserve_available_locker($1, 'L', '2027-02-01T10:00:00Z', '2027-02-01T14:00:00Z', now() + interval '30 min', null)`,
        [site.id]
      );
      assert.equal(r1.rows.length, 1);
      assert.equal(r1.rows[0].locker_number, "L01");

      // Pendant que c1 tient le verrou sur L01, c2 doit obtenir L02 immédiatement (SKIP LOCKED)
      await c2.query("BEGIN");
      const r2 = await c2.query(
        `select * from public.reserve_available_locker($1, 'L', '2027-02-01T10:00:00Z', '2027-02-01T14:00:00Z', now() + interval '30 min', null)`,
        [site.id]
      );
      assert.equal(r2.rows.length, 1);
      assert.equal(r2.rows[0].locker_number, "L02");

      await c1.query("COMMIT");
      await c2.query("COMMIT");
    } finally {
      c1.release();
      c2.release();
    }

    // B) Test 5 clients simultanés sur 1 seul casier XL disponible : exactement 1 gagnant
    await pool.query(
      `insert into public.lockers (site_id, number, status, physical, commercial, technical)
       values ($1, 'XL01', 'available', '{}'::jsonb, '{"typeId":"type_XL","bookable":true}'::jsonb, '{}'::jsonb)`,
      [site.id]
    );

    const attempts = await Promise.all(
      Array.from({ length: 5 }, (_, idx) =>
        pool.query(
          `select * from public.reserve_available_locker($1, 'XL', '2027-02-02T10:00:00Z', '2027-02-02T14:00:00Z', now() + interval '30 min', null)`,
          [site.id]
        ).then((res) => ({ idx, rows: res.rows }))
      )
    );

    const winners = attempts.filter((a) => a.rows.length === 1);
    const losers = attempts.filter((a) => a.rows.length === 0);
    assert.equal(winners.length, 1, "Un seul client doit obtenir le dernier casier XL");
    assert.equal(losers.length, 4, "Les 4 autres clients doivent recevoir 0 casier");
  } finally {
    await pool.end();
  }
});

test("SQL 1.1 — Contrainte EXCLUDE USING gist bloque les chevauchements (23P01) et autorise les créneaux contigus", { skip: skipReason }, async () => {
  await withClient(async (client) => {
    const { rows: [site] } = await client.query(
      `insert into public.sites (name, city) values ('Site Gist', 'Bordeaux') returning id`
    );
    const { rows: [locker] } = await client.query(
      `insert into public.lockers (site_id, number, status, physical, commercial, technical)
       values ($1, 'L10', 'available', '{}'::jsonb, '{"typeId":"type_L","bookable":true}'::jsonb, '{}'::jsonb)
       returning id`,
      [site.id]
    );

    // 1re réservation [10h, 14h)
    const { rows: [b1] } = await client.query(
      `insert into public.bookings (email, site_id, locker_id, locker_number, size_code, starts_at, ends_at, status)
       values ('a@dropbags.test', $1, $2, 'L10', 'L', '2027-03-01T10:00:00Z', '2027-03-01T14:00:00Z', 'confirmed')
       returning id`,
      [site.id, locker.id]
    );
    assert.ok(b1.id);

    // Tentative de chevauchement [12h, 16h) sur le même casier -> DOIT échouer avec code 23P01
    await assert.rejects(
      () =>
        client.query(
          `insert into public.bookings (email, site_id, locker_id, locker_number, size_code, starts_at, ends_at, status)
           values ('b@dropbags.test', $1, $2, 'L10', 'L', '2027-03-01T12:00:00Z', '2027-03-01T16:00:00Z', 'pending_payment')`,
          [site.id, locker.id]
        ),
      (err) => err.code === "23P01"
    );

    // Créneau contigu [14h, 18h) sur le même casier -> DOIT réussir
    const { rows: [b2] } = await client.query(
      `insert into public.bookings (email, site_id, locker_id, locker_number, size_code, starts_at, ends_at, status)
       values ('c@dropbags.test', $1, $2, 'L10', 'L', '2027-03-01T14:00:00Z', '2027-03-01T18:00:00Z', 'confirmed')
       returning id`,
      [site.id, locker.id]
    );
    assert.ok(b2.id);

    // Vérification de la clé étrangère access_logs.booking_id (bigint)
    const { rows: [logRow] } = await client.query(
      `insert into public.access_logs (booking_id, method, allowed, door_opened, source)
       values ($1, 'qr', true, true, 'integration_test')
       returning id, booking_id`,
      [b1.id]
    );
    assert.equal(String(logRow.booking_id), String(b1.id));
  });
});

test("SQL 1.1 — Holds temporaires expirés et libération sécurisée des casiers", { skip: skipReason }, async () => {
  await withClient(async (client) => {
    const { rows: [site] } = await client.query(
      `insert into public.sites (name, city) values ('Site Holds', 'Nice') returning id`
    );
    const { rows: [lkExpired] } = await client.query(
      `insert into public.lockers (site_id, number, status, physical, commercial, technical)
       values ($1, 'M01', 'reserved', '{}'::jsonb, '{"typeId":"type_M","bookable":true}'::jsonb, '{}'::jsonb)
       returning id`,
      [site.id]
    );
    const { rows: [lkValid] } = await client.query(
      `insert into public.lockers (site_id, number, status, physical, commercial, technical)
       values ($1, 'M02', 'reserved', '{}'::jsonb, '{"typeId":"type_M","bookable":true}'::jsonb, '{}'::jsonb)
       returning id`,
      [site.id]
    );
    const { rows: [lkMaint] } = await client.query(
      `insert into public.lockers (site_id, number, status, physical, commercial, technical)
       values ($1, 'M03', 'maintenance', '{}'::jsonb, '{"typeId":"type_M","bookable":true}'::jsonb, '{}'::jsonb)
       returning id`,
      [site.id]
    );

    // Hold expiré sur M01
    const { rows: [bExpired] } = await client.query(
      `insert into public.bookings (email, site_id, locker_id, locker_number, starts_at, ends_at, hold_expires_at, status)
       values ('exp@dropbags.test', $1, $2, 'M01', '2027-04-01T10:00:00Z', '2027-04-01T14:00:00Z', now() - interval '5 minutes', 'pending_payment')
       returning id`,
      [site.id, lkExpired.id]
    );
    await client.query(`update public.lockers set current_booking_id = $1 where id = $2`, [bExpired.id, lkExpired.id]);

    // Hold encore valide sur M02
    const { rows: [bValid] } = await client.query(
      `insert into public.bookings (email, site_id, locker_id, locker_number, starts_at, ends_at, hold_expires_at, status)
       values ('ok@dropbags.test', $1, $2, 'M02', '2027-04-01T10:00:00Z', '2027-04-01T14:00:00Z', now() + interval '25 minutes', 'pending_payment')
       returning id`,
      [site.id, lkValid.id]
    );
    await client.query(`update public.lockers set current_booking_id = $1 where id = $2`, [bValid.id, lkValid.id]);

    // Exécution de release_expired_booking_holds()
    const { rows: [relRes] } = await client.query(`select public.release_expired_booking_holds() as released`);
    assert.equal(relRes.released, 1);

    // M01 doit être redevenu available et son booking expired
    const { rows: [m1After] } = await client.query(`select status, current_booking_id from public.lockers where id = $1`, [lkExpired.id]);
    const { rows: [b1After] } = await client.query(`select status from public.bookings where id = $1`, [bExpired.id]);
    assert.equal(m1After.status, "available");
    assert.equal(m1After.current_booking_id, null);
    assert.equal(b1After.status, "expired");

    // M02 doit rester reserved et son booking pending_payment
    const { rows: [m2After] } = await client.query(`select status from public.lockers where id = $1`, [lkValid.id]);
    const { rows: [b2After] } = await client.query(`select status from public.bookings where id = $1`, [bValid.id]);
    assert.equal(m2After.status, "reserved");
    assert.equal(b2After.status, "pending_payment");

    // release_locker_by_id ne doit PAS libérer M03 (en maintenance)
    await client.query(`select public.release_locker_by_id($1, null)`, [lkMaint.id]);
    const { rows: [m3After] } = await client.query(`select status from public.lockers where id = $1`, [lkMaint.id]);
    assert.equal(m3After.status, "maintenance");

    // release_locker_by_id ne doit PAS repasser M02 à available tant qu'une autre réservation active/valide existe
    await client.query(`select public.release_locker_by_id($1, 999999)`, [lkValid.id]);
    const { rows: [m2Protected] } = await client.query(`select status from public.lockers where id = $1`, [lkValid.id]);
    assert.equal(m2Protected.status, "reserved");

    // Mais lorsque le booking valide est annulé puis libéré, M02 redevient available
    await client.query(`update public.bookings set status = 'cancelled' where id = $1`, [bValid.id]);
    await client.query(`select public.release_locker_by_id($1, $2)`, [lkValid.id, bValid.id]);
    const { rows: [m2Free] } = await client.query(`select status, current_booking_id from public.lockers where id = $1`, [lkValid.id]);
    assert.equal(m2Free.status, "available");
    assert.equal(m2Free.current_booking_id, null);
  });
});
