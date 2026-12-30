const supabase = require("../config/supabase");

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const BLOCKING_BOOKING_STATUSES = [
  "pending_payment",
  "pending",
  "confirmed",
  "authorized",
  "active",
  "unclaimed",
];

function isValidUuid(value) {
  return typeof value === "string" && UUID_RE.test(value);
}

/**
 * Vérifie si deux intervalles semi-ouverts [startA, endA) et [startB, endB) se chevauchent.
 */
function hasPeriodOverlap(startA, endA, startB, endB) {
  const a1 = new Date(startA).getTime();
  const a2 = new Date(endA).getTime();
  const b1 = new Date(startB).getTime();
  const b2 = new Date(endB).getTime();
  if ([a1, a2, b1, b2].some((v) => Number.isNaN(v))) {
    return false;
  }
  return a1 < b2 && b1 < a2;
}

/**
 * Attribution transactionnelle d'un casier disponible dans Supabase (FOR UPDATE SKIP LOCKED).
 * Aucun nombre de casiers n'est codé en dur.
 */
async function assignLocker({
  siteId = null,
  sizeCode = null,
  startsAt = null,
  endsAt = null,
  holdExpiresAt = null,
  bookingId = null,
} = {}) {
  const { data, error } = await supabase.rpc("reserve_available_locker", {
    p_site_id: siteId || null,
    p_size_code: sizeCode ? String(sizeCode).toUpperCase() : null,
    p_starts_at: startsAt || null,
    p_ends_at: endsAt || null,
    p_hold_expires_at: holdExpiresAt || null,
    p_booking_id: bookingId ?? null,
  });

  if (error) {
    throw new Error(`Locker assignment failed: ${error.message}`);
  }

  const row = Array.isArray(data) ? data[0] : data;
  if (!row || !row.locker_id) {
    return null;
  }

  return {
    id: row.locker_id,
    number: row.locker_number,
    siteId: row.site_id,
    sizeCode: row.size_code || null,
  };
}

/**
 * Libère un casier dans Supabase par UUID (prioritaire) ou par numéro (rétrocompatibilité).
 */
async function releaseLocker(lockerIdOrNumber, { bookingId = null } = {}) {
  if (!lockerIdOrNumber) {
    return null;
  }

  if (isValidUuid(String(lockerIdOrNumber))) {
    const { data, error } = await supabase.rpc("release_locker_by_id", {
      p_locker_id: String(lockerIdOrNumber),
      p_booking_id: bookingId ?? null,
    });
    if (error) {
      throw new Error(`Locker release failed: ${error.message}`);
    }
    return { released: Boolean(data), lockerId: String(lockerIdOrNumber) };
  }

  const { data, error } = await supabase
    .from("lockers")
    .update({ status: "available", current_booking_id: null })
    .eq("number", String(lockerIdOrNumber))
    .not("status", "in", "(maintenance,error,offline,unclaimed)")
    .select()
    .maybeSingle();

  if (error) {
    throw new Error(`Locker release by number failed: ${error.message}`);
  }

  return data || null;
}

/**
 * Libère les blocages temporaires de paiement expirés.
 */
async function releaseExpiredHolds() {
  const { data, error } = await supabase.rpc("release_expired_booking_holds");
  if (error) {
    throw new Error(`Expired holds release failed: ${error.message}`);
  }
  return { released: Number(data || 0) };
}

/**
 * Retourne le premier casier disponible (dynamiquement depuis Supabase).
 */
async function getLockersStatus({ siteId = null } = {}) {
  let query = supabase
    .from("lockers")
    .select("id, site_id, number, status, commercial")
    .eq("status", "available")
    .order("number", { ascending: true })
    .limit(1);

  if (siteId) {
    query = query.eq("site_id", siteId);
  }

  const { data, error } = await query;
  if (error) {
    throw new Error(`Locker status lookup failed: ${error.message}`);
  }

  return data && data[0] ? data[0] : null;
}

module.exports = {
  BLOCKING_BOOKING_STATUSES,
  isValidUuid,
  hasPeriodOverlap,
  assignLocker,
  releaseLocker,
  releaseExpiredHolds,
  getLockersStatus,
};
