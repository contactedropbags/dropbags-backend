const supabase = require("../config/supabase");
const lockerService = require("./lockerService");
const pricingService = require("./pricingService");

const UNAVAILABLE_LOCKER_STATUSES = new Set(["maintenance", "error", "offline", "unclaimed"]);

function extractSizeCodeFromLocker(locker) {
  const rawType = locker?.commercial?.typeId || "";
  const code = String(rawType).replace(/^type_/i, "").toUpperCase();
  return pricingService.ALLOWED_SIZES.includes(code) ? code : null;
}

function formatPublicPricingRow(row) {
  const base = {
    sizeCode: row.size_code,
    enabled: Boolean(row.enabled),
    pricingMode: row.pricing_mode,
    currency: row.currency || "EUR",
  };
  if (row.pricing_mode === "fixed") {
    return {
      ...base,
      fixedPriceCents: row.fixed_price_cents,
      fixedDurationHours: row.fixed_duration_hours,
    };
  }
  return {
    ...base,
    packages: {
      "2h": row.package_2h_cents ?? null,
      "4h": row.package_4h_cents ?? null,
      "6h": row.package_6h_cents ?? null,
      "24h": row.package_24h_cents ?? null,
    },
    overtimeGraceMinutes: row.overtime_grace_minutes ?? 10,
    overtimeHourlyCents: row.overtime_hourly_cents ?? null,
    maxDurationHours: row.max_duration_hours ?? 72,
  };
}

/**
 * Liste publique des sites en ligne avec leurs tailles activées et tarifs configurés.
 */
async function listPublicSites() {
  const { data: sites, error: sitesErr } = await supabase
    .from("sites")
    .select("id, name, city, address, status, lat, lng, timezone, currency, opening_hours, locker_type_ids")
    .eq("status", "online")
    .order("name", { ascending: true });

  if (sitesErr) {
    throw new Error(`Unable to fetch public sites: ${sitesErr.message}`);
  }

  const siteList = sites || [];
  if (siteList.length === 0) {
    return [];
  }

  const siteIds = siteList.map((s) => s.id);
  const { data: pricingRows, error: pricingErr } = await supabase
    .from("site_pricing")
    .select("*")
    .in("site_id", siteIds)
    .eq("enabled", true);

  if (pricingErr) {
    throw new Error(`Unable to fetch public site pricing: ${pricingErr.message}`);
  }

  const pricingBySite = new Map();
  for (const row of pricingRows || []) {
    if (!pricingBySite.has(row.site_id)) {
      pricingBySite.set(row.site_id, []);
    }
    pricingBySite.get(row.site_id).push(formatPublicPricingRow(row));
  }

  return siteList.map((site) => {
    const enabledSizes = Array.isArray(site.locker_type_ids)
      ? site.locker_type_ids.map((id) => String(id).replace(/^type_/i, "").toUpperCase())
      : pricingService.ALLOWED_SIZES;

    return {
      id: site.id,
      name: site.name,
      city: site.city,
      address: site.address,
      lat: site.lat,
      lng: site.lng,
      timezone: site.timezone || "Europe/Paris",
      currency: site.currency || "EUR",
      openingHours: site.opening_hours,
      enabledSizes,
      pricing: pricingBySite.get(site.id) || [],
    };
  });
}

async function getSiteById(siteId) {
  const { data, error } = await supabase
    .from("sites")
    .select("*")
    .eq("id", siteId)
    .maybeSingle();

  if (error) {
    throw new Error(`Unable to fetch site: ${error.message}`);
  }
  return data || null;
}

/**
 * Calcule les disponibilités d'un site par taille sur une période [startsAt, endsAt).
 */
async function getSiteAvailability({ siteId, startsAt, endsAt, sizeCode = null }) {
  const site = await getSiteById(siteId);
  if (!site) {
    throw pricingService.createValidationError("SITE_NOT_FOUND", "Site introuvable.", 404);
  }
  if (site.status && site.status !== "online") {
    throw pricingService.createValidationError("SITE_UNAVAILABLE", "Ce site n'est pas ouvert.", 409);
  }

  const startDate = new Date(startsAt);
  const endDate = new Date(endsAt);
  if (Number.isNaN(startDate.getTime()) || Number.isNaN(endDate.getTime()) || startDate >= endDate) {
    throw pricingService.createValidationError("INVALID_PERIOD", "Période de disponibilité invalide.");
  }

  const normalizedFilterSize = sizeCode ? pricingService.normalizeSizeCode(sizeCode) : null;
  if (sizeCode && !normalizedFilterSize) {
    throw pricingService.createValidationError("INVALID_SIZE_CODE", "Taille invalide (S, M, L ou XL).");
  }

  // Libère d'abord les blocages temporaires expirés si le RPC est disponible
  await lockerService.releaseExpiredHolds().catch(() => {});

  const { data: lockers, error: lockersErr } = await supabase
    .from("lockers")
    .select("id, site_id, number, status, commercial")
    .eq("site_id", siteId);

  if (lockersErr) {
    throw new Error(`Unable to fetch lockers: ${lockersErr.message}`);
  }

  const bookableLockers = (lockers || []).filter((l) => {
    if (UNAVAILABLE_LOCKER_STATUSES.has(String(l.status || "").toLowerCase())) {
      return false;
    }
    if (l.commercial && l.commercial.bookable === false) {
      return false;
    }
    const lockerSize = extractSizeCodeFromLocker(l);
    if (!lockerSize) return false;
    if (normalizedFilterSize && lockerSize !== normalizedFilterSize) return false;
    return true;
  });

  const lockerIds = bookableLockers.map((l) => l.id);
  let blockingBookings = [];
  if (lockerIds.length > 0) {
    const { data: bookingsData, error: bookingsErr } = await supabase
      .from("bookings")
      .select("id, locker_id, status, starts_at, ends_at, hold_expires_at")
      .in("locker_id", lockerIds)
      .in("status", lockerService.BLOCKING_BOOKING_STATUSES);

    if (bookingsErr) {
      throw new Error(`Unable to fetch blocking bookings: ${bookingsErr.message}`);
    }
    blockingBookings = bookingsData || [];
  }

  const now = Date.now();
  const occupiedLockerIds = new Set();
  for (const b of blockingBookings) {
    if (!b.locker_id) continue;
    if (
      (b.status === "pending_payment" || b.status === "pending") &&
      b.hold_expires_at &&
      new Date(b.hold_expires_at).getTime() < now
    ) {
      continue;
    }
    if (b.starts_at && b.ends_at) {
      if (lockerService.hasPeriodOverlap(startDate, endDate, b.starts_at, b.ends_at)) {
        occupiedLockerIds.add(b.locker_id);
      }
    } else {
      // Réservation active sans créneau borné -> bloque le casier par sécurité
      occupiedLockerIds.add(b.locker_id);
    }
  }

  const summary = {};
  const targetSizes = normalizedFilterSize ? [normalizedFilterSize] : pricingService.ALLOWED_SIZES;
  for (const code of targetSizes) {
    summary[code] = { sizeCode: code, total: 0, availableCount: 0, available: false };
  }

  for (const locker of bookableLockers) {
    const code = extractSizeCodeFromLocker(locker);
    if (!summary[code]) continue;
    summary[code].total += 1;
    if (!occupiedLockerIds.has(locker.id)) {
      summary[code].availableCount += 1;
      summary[code].available = true;
    }
  }

  return {
    siteId: site.id,
    timezone: site.timezone || "Europe/Paris",
    startsAt: startDate.toISOString(),
    endsAt: endDate.toISOString(),
    sizes: Object.values(summary),
  };
}

module.exports = {
  extractSizeCodeFromLocker,
  formatPublicPricingRow,
  listPublicSites,
  getSiteById,
  getSiteAvailability,
};
