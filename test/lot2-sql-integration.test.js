const test = require("node:test");
const assert = require("node:assert/strict");
const { Client } = require("pg");

const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL;
if (TEST_DATABASE_URL) {
  const parsed = new URL(TEST_DATABASE_URL);
  if (parsed.hostname !== "127.0.0.1" && parsed.hostname !== "localhost") {
    throw new Error(
      `Refus de sécurité : TEST_DATABASE_URL doit cibler localhost/127.0.0.1 (reçu: ${parsed.hostname})`
    );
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

test("SQL 2.1 / 2.2 / 2.7 — Table site_pricing, contraintes et immuabilité du pricing_snapshot", { skip: skipReason }, async () => {
  await withClient(async (client) => {
    const { rows: [site] } = await client.query(
      `insert into public.sites (name, city) values ('Site Tarifs', 'Paris') returning id`
    );
    const { rows: [locker] } = await client.query(
      `insert into public.lockers (site_id, number, status, physical, commercial, technical)
       values ($1, 'L01', 'available', '{}'::jsonb, '{"typeId":"type_L","bookable":true}'::jsonb, '{}'::jsonb)
       returning id`,
      [site.id]
    );

    // 1. Insertion tarif fixe L à 900 centimes / 24h
    await client.query(
      `insert into public.site_pricing (site_id, size_code, enabled, pricing_mode, currency, fixed_price_cents, fixed_duration_hours)
       values ($1, 'L', true, 'fixed', 'EUR', 900, 24)`,
      [site.id]
    );

    // 2. Insertion forfaits XL 2h/4h/6h/24h avec paramètres de dépassement configurables
    await client.query(
      `insert into public.site_pricing (site_id, size_code, enabled, pricing_mode, currency, package_2h_cents, package_4h_cents, package_6h_cents, package_24h_cents, overtime_grace_minutes, overtime_hourly_cents, max_duration_hours)
       values ($1, 'XL', true, 'packages', 'EUR', 400, 600, 1000, 1200, 10, 200, 72)`,
      [site.id]
    );

    // 2b. Contrainte max_duration_hours >= 24 vérifiée
    await assert.rejects(
      () =>
        client.query(
          `insert into public.site_pricing (site_id, size_code, pricing_mode, package_2h_cents, max_duration_hours)
           values ($1, 'M', 'packages', 400, 12)`,
          [site.id]
        ),
      (err) => err.code === "23514"
    );

    // 3. Unicité (site_id, size_code) vérifiée
    await assert.rejects(
      () =>
        client.query(
          `insert into public.site_pricing (site_id, size_code, pricing_mode, fixed_price_cents, fixed_duration_hours)
           values ($1, 'L', 'fixed', 1000, 24)`,
          [site.id]
        ),
      (err) => err.code === "23505"
    );

    // 4. Contrainte prix strictement positif (> 0)
    await assert.rejects(
      () =>
        client.query(
          `insert into public.site_pricing (site_id, size_code, pricing_mode, fixed_price_cents, fixed_duration_hours)
           values ($1, 'S', 'fixed', -100, 24)`,
          [site.id]
        ),
      (err) => err.code === "23514"
    );

    // 5. Réservation #1 enregistrée au tarif initial (900 centimes) avec pricing_snapshot
    const snap1 = { version: 1, sizeCode: "L", pricingMode: "fixed", formula: "fixed", amountCents: 900, currency: "EUR" };
    const { rows: [b1] } = await client.query(
      `insert into public.bookings (email, site_id, locker_id, locker_number, size_code, formula, amount_cents, currency, pricing_snapshot, starts_at, ends_at, status)
       values ('b1@dropbags.test', $1, $2, 'L01', 'L', 'fixed', 900, 'EUR', $3::jsonb, '2027-05-01T10:00:00Z', '2027-05-02T10:00:00Z', 'confirmed')
       returning id`,
      [site.id, locker.id, JSON.stringify(snap1)]
    );

    // 6. Modification du tarif back-office (900 -> 1050 centimes)
    await client.query(
      `update public.site_pricing set fixed_price_cents = 1050 where site_id = $1 and size_code = 'L'`,
      [site.id]
    );

    // 7. Réservation #2 (créneau ultérieur) au nouveau tarif (1050 centimes)
    const snap2 = { version: 1, sizeCode: "L", pricingMode: "fixed", formula: "fixed", amountCents: 1050, currency: "EUR" };
    const { rows: [b2] } = await client.query(
      `insert into public.bookings (email, site_id, locker_id, locker_number, size_code, formula, amount_cents, currency, pricing_snapshot, starts_at, ends_at, status)
       values ('b2@dropbags.test', $1, $2, 'L01', 'L', 'fixed', 1050, 'EUR', $3::jsonb, '2027-05-03T10:00:00Z', '2027-05-04T10:00:00Z', 'confirmed')
       returning id`,
      [site.id, locker.id, JSON.stringify(snap2)]
    );

    // 8. Vérification que la réservation #1 n'a pas changé
    const { rows: [check1] } = await client.query(
      `select amount_cents, pricing_snapshot from public.bookings where id = $1`,
      [b1.id]
    );
    const { rows: [check2] } = await client.query(
      `select amount_cents, pricing_snapshot from public.bookings where id = $1`,
      [b2.id]
    );
    assert.equal(check1.amount_cents, 900);
    assert.equal(check1.pricing_snapshot.amountCents, 900);
    assert.equal(check2.amount_cents, 1050);
    assert.equal(check2.pricing_snapshot.amountCents, 1050);
  });
});

test("SQL 2.3 — Statut unclaimed bloque la réattribution et empêche toute libération automatique", { skip: skipReason }, async () => {
  await withClient(async (client) => {
    const { rows: [site] } = await client.query(
      `insert into public.sites (name, city) values ('Site Unclaimed', 'Toulouse') returning id`
    );
    const { rows: [locker] } = await client.query(
      `insert into public.lockers (site_id, number, status, physical, commercial, technical)
       values ($1, 'XL99', 'unclaimed', '{}'::jsonb, '{"typeId":"type_XL","bookable":true}'::jsonb, '{}'::jsonb)
       returning id`,
      [site.id]
    );

    const { rows: [bUnclaimed] } = await client.query(
      `insert into public.bookings (email, site_id, locker_id, locker_number, size_code, starts_at, ends_at, unclaimed_at, status)
       values ('lost@dropbags.test', $1, $2, 'XL99', 'XL', '2027-06-01T10:00:00Z', '2027-06-02T10:00:00Z', now(), 'unclaimed')
       returning id`,
      [site.id, locker.id]
    );
    await client.query(`update public.lockers set current_booking_id = $1 where id = $2`, [bUnclaimed.id, locker.id]);

    // 1. reserve_available_locker ne doit JAMAIS attribuer ce casier (même sur une autre date)
    const allocRes = await client.query(
      `select * from public.reserve_available_locker($1, 'XL', '2027-06-10T10:00:00Z', '2027-06-10T14:00:00Z', now() + interval '30 min', null)`,
      [site.id]
    );
    assert.equal(allocRes.rows.length, 0);

    // 2. release_locker_by_id ne doit JAMAIS libérer automatiquement un casier unclaimed
    await client.query(`select public.release_locker_by_id($1, $2)`, [locker.id, bUnclaimed.id]);
    const { rows: [lkStillBlocked] } = await client.query(
      `select status, current_booking_id from public.lockers where id = $1`,
      [locker.id]
    );
    assert.equal(lkStillBlocked.status, "unclaimed");
    assert.equal(String(lkStillBlocked.current_booking_id), String(bUnclaimed.id));

    // 3. Confirmation administrative du retrait -> historisation + remise en available
    await client.query(
      `update public.bookings
       set status = 'completed',
           retrieved_by_admin_at = now(),
           retrieved_by_admin_email = 'admin@dropbags.test',
           retrieval_notes = 'Retiré et consigné'
       where id = $1`,
      [bUnclaimed.id]
    );
    await client.query(
      `update public.lockers set status = 'available', current_booking_id = null where id = $1`,
      [locker.id]
    );

    const allocAfter = await client.query(
      `select * from public.reserve_available_locker($1, 'XL', '2027-06-10T10:00:00Z', '2027-06-10T14:00:00Z', now() + interval '30 min', null)`,
      [site.id]
    );
    assert.equal(allocAfter.rows.length, 1);
    assert.equal(allocAfter.rows[0].locker_number, "XL99");
  });
});
