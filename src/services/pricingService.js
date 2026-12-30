const supabase = require("../config/supabase");

const ALLOWED_SIZES = ["S", "M", "L", "XL"];
const ALLOWED_PRICING_MODES = ["fixed", "packages"];
const PACKAGE_DURATIONS = {
  "2h": 2,
  "4h": 4,
  "6h": 6,
  "24h": 24,
};

const HOUR_MS = 60 * 60 * 1000;
const MINUTE_MS = 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

const EMAIL_RE = /^[a-zA-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?(?:\.[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)+$/;
const E164_RE = /^\+[1-9]\d{6,14}$/;
const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const TIME_RE = /^([01]\d|2[0-3]):([0-5]\d)(?::([0-5]\d))?$/;

function createValidationError(code, message, statusCode = 400) {
  const err = new Error(message);
  err.code = code;
  err.statusCode = statusCode;
  return err;
}

function normalizeSizeCode(sizeCode) {
  if (!sizeCode) return null;
  const code = String(sizeCode).trim().toUpperCase();
  return ALLOWED_SIZES.includes(code) ? code : null;
}

function normalizePositiveInt(value) {
  if (value === null || value === undefined || value === "") return null;
  const n = Number(value);
  if (!Number.isInteger(n) || n <= 0) return NaN;
  return n;
}

function normalizeNonNegativeInt(value, defaultValue) {
  if (value === null || value === undefined || value === "") return defaultValue;
  const n = Number(value);
  if (!Number.isInteger(n) || n < 0) return NaN;
  return n;
}

/**
 * Normalise un numéro de téléphone international au format E.164 (ex: +33612345678, +447911123456, +14155552671).
 * Aucune restriction au préfixe +33.
 */
function normalizeInternationalPhone(rawPhone) {
  if (typeof rawPhone !== "string") return null;
  let compact = rawPhone.trim().replace(/[\s().-]/g, "");
  if (!compact) return null;

  // Format international avec préfixe 00 -> +
  if (compact.startsWith("00")) {
    compact = `+${compact.slice(2)}`;
  }

  // Format national français 10 chiffres (0X...) toléré par confort et converti en +33
  if (!compact.startsWith("+") && /^0[1-9]\d{8}$/.test(compact)) {
    compact = `+33${compact.slice(1)}`;
  }

  if (!E164_RE.test(compact)) {
    return null;
  }

  return compact;
}

/**
 * Valide une configuration tarifaire back-office pour un couple (site, taille).
 * Aucun tarif commercial n'est codé en dur.
 */
function validateSitePricingPayload(payload = {}) {
  const sizeCode = normalizeSizeCode(payload.sizeCode || payload.size_code);
  if (!sizeCode) {
    throw createValidationError("INVALID_SIZE_CODE", "Taille invalide (valeurs autorisées : S, M, L, XL).");
  }

  const pricingMode = String(payload.pricingMode || payload.pricing_mode || "").toLowerCase();
  if (!ALLOWED_PRICING_MODES.includes(pricingMode)) {
    throw createValidationError("INVALID_PRICING_MODE", "Mode tarifaire invalide (fixed ou packages).");
  }

  const enabled = payload.enabled === undefined ? true : Boolean(payload.enabled);
  const currency = String(payload.currency || "EUR").trim().toUpperCase();
  if (currency.length !== 3) {
    throw createValidationError("INVALID_CURRENCY", "Code devise ISO à 3 lettres requis.");
  }

  const fixedPriceCents = normalizePositiveInt(payload.fixedPriceCents ?? payload.fixed_price_cents);
  const fixedDurationHours = normalizePositiveInt(payload.fixedDurationHours ?? payload.fixed_duration_hours);
  const package2hCents = normalizePositiveInt(payload.package2hCents ?? payload.package_2h_cents);
  const package4hCents = normalizePositiveInt(payload.package4hCents ?? payload.package_4h_cents);
  const package6hCents = normalizePositiveInt(payload.package6hCents ?? payload.package_6h_cents);
  const package24hCents = normalizePositiveInt(payload.package24hCents ?? payload.package_24h_cents);

  const overtimeGraceMinutes = normalizeNonNegativeInt(
    payload.overtimeGraceMinutes ?? payload.overtime_grace_minutes,
    10
  );
  const overtimeHourlyCents = normalizePositiveInt(
    payload.overtimeHourlyCents ?? payload.overtime_hourly_cents
  );
  const maxDurationHours = normalizePositiveInt(
    payload.maxDurationHours ?? payload.max_duration_hours ?? 72
  );

  for (const [field, val] of Object.entries({
    fixedPriceCents,
    fixedDurationHours,
    package2hCents,
    package4hCents,
    package6hCents,
    package24hCents,
    overtimeGraceMinutes,
    overtimeHourlyCents,
    maxDurationHours,
  })) {
    if (Number.isNaN(val)) {
      throw createValidationError("INVALID_PRICE_VALUE", `${field} contient une valeur numérique invalide.`);
    }
  }

  if (maxDurationHours < 24) {
    throw createValidationError("INVALID_MAX_DURATION", "maxDurationHours doit être supérieur ou égal à 24 heures.");
  }

  if (enabled && pricingMode === "fixed") {
    if (!fixedPriceCents) {
      throw createValidationError("FIXED_PRICE_REQUIRED", "fixedPriceCents est requis en mode prix fixe.");
    }
    if (!fixedDurationHours) {
      throw createValidationError("FIXED_DURATION_REQUIRED", "fixedDurationHours est requis en mode prix fixe.");
    }
  }

  if (enabled && pricingMode === "packages") {
    if (!package2hCents && !package4hCents && !package6hCents && !package24hCents) {
      throw createValidationError(
        "PACKAGE_PRICE_REQUIRED",
        "Au moins un forfait (2h, 4h, 6h ou 24h) doit être configuré en mode packages."
      );
    }
  }

  return {
    size_code: sizeCode,
    enabled,
    pricing_mode: pricingMode,
    currency,
    fixed_price_cents: pricingMode === "fixed" ? fixedPriceCents : null,
    fixed_duration_hours: pricingMode === "fixed" ? fixedDurationHours : null,
    package_2h_cents: pricingMode === "packages" ? package2hCents : null,
    package_4h_cents: pricingMode === "packages" ? package4hCents : null,
    package_6h_cents: pricingMode === "packages" ? package6hCents : null,
    package_24h_cents: pricingMode === "packages" ? package24hCents : null,
    overtime_grace_minutes: overtimeGraceMinutes,
    overtime_hourly_cents: pricingMode === "packages" ? overtimeHourlyCents : null,
    max_duration_hours: maxDurationHours,
  };
}

/**
 * Valide strictement les coordonnées client (nom, prénom, email unique, téléphone international E.164).
 * Aucune création de compte obligatoire et aucune restriction au préfixe +33.
 */
function validateCustomerInfo({ firstName, lastName, email, phone } = {}) {
  const errors = [];

  const cleanFirst = typeof firstName === "string" ? firstName.trim() : "";
  const cleanLast = typeof lastName === "string" ? lastName.trim() : "";
  const cleanEmail = typeof email === "string" ? email.trim().toLowerCase() : "";
  const normalizedPhone = normalizeInternationalPhone(phone);

  if (cleanFirst.length < 1 || cleanFirst.length > 100) {
    errors.push({ field: "firstName", code: "INVALID_FIRST_NAME", message: "Prénom requis." });
  }
  if (cleanLast.length < 1 || cleanLast.length > 100) {
    errors.push({ field: "lastName", code: "INVALID_LAST_NAME", message: "Nom requis." });
  }
  if (!EMAIL_RE.test(cleanEmail) || cleanEmail.includes("..")) {
    errors.push({ field: "email", code: "INVALID_EMAIL", message: "Adresse email invalide." });
  }
  if (!normalizedPhone) {
    errors.push({
      field: "phone",
      code: "INVALID_PHONE",
      message: "Numéro de téléphone international valide requis (format E.164, ex: +33612345678, +447911123456).",
    });
  }

  return {
    valid: errors.length === 0,
    errors,
    normalized: {
      firstName: cleanFirst,
      lastName: cleanLast,
      email: cleanEmail,
      phone: normalizedPhone,
    },
  };
}

/**
 * Convertit une date/heure locale (YYYY-MM-DD + HH:mm) dans un fuseau IANA (ex: Europe/Paris) en Date UTC.
 */
function zonedLocalToUtcDate(dateStr, timeStr, timeZone = "Europe/Paris") {
  const dm = DATE_RE.exec(String(dateStr || "").trim());
  const tm = TIME_RE.exec(String(timeStr || "").trim());
  if (!dm || !tm) {
    throw createValidationError("INVALID_DATE_TIME", "Format attendu : date YYYY-MM-DD et heure HH:mm.");
  }

  const year = Number(dm[1]);
  const month = Number(dm[2]);
  const day = Number(dm[3]);
  const hour = Number(tm[1]);
  const minute = Number(tm[2]);
  const second = Number(tm[3] || 0);

  const checkDate = new Date(Date.UTC(year, month - 1, day, hour, minute, second));
  if (
    checkDate.getUTCFullYear() !== year ||
    checkDate.getUTCMonth() !== month - 1 ||
    checkDate.getUTCDate() !== day
  ) {
    throw createValidationError("INVALID_DATE_TIME", "Date calendaire invalide.");
  }

  let dtf;
  try {
    dtf = new Intl.DateTimeFormat("en-US", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hour12: false,
    });
  } catch {
    throw createValidationError("INVALID_TIMEZONE", `Fuseau horaire invalide : ${timeZone}`);
  }

  const getOffsetMs = (utcMs) => {
    const parts = dtf.formatToParts(new Date(utcMs));
    const map = Object.fromEntries(parts.map((p) => [p.type, p.value]));
    const h = map.hour === "24" ? 0 : Number(map.hour);
    const asUtc = Date.UTC(
      Number(map.year),
      Number(map.month) - 1,
      Number(map.day),
      h,
      Number(map.minute),
      Number(map.second)
    );
    return asUtc - utcMs;
  };

  const targetLocalAsUtc = checkDate.getTime();
  const offset1 = getOffsetMs(targetLocalAsUtc);
  const guessUtc = targetLocalAsUtc - offset1;
  const offset2 = getOffsetMs(guessUtc);
  return new Date(targetLocalAsUtc - offset2);
}

/**
 * Résout la fenêtre temporelle [startsAt, endsAt) en ISO UTC à partir d'un ISO ou de date/heure + fuseau du site.
 */
function resolveReservationWindow({
  startsAt = null,
  arrivalDate = null,
  arrivalTime = null,
  timezone = "Europe/Paris",
  durationHours,
}) {
  if (!Number.isInteger(durationHours) || durationHours <= 0) {
    throw createValidationError("INVALID_DURATION", "Durée de réservation invalide.");
  }

  let startDate;
  if (startsAt) {
    startDate = new Date(startsAt);
    if (Number.isNaN(startDate.getTime())) {
      throw createValidationError("INVALID_DATE_TIME", "Date de début startsAt invalide.");
    }
  } else if (arrivalDate && arrivalTime) {
    startDate = zonedLocalToUtcDate(arrivalDate, arrivalTime, timezone);
  } else {
    throw createValidationError(
      "DATE_TIME_REQUIRED",
      "Fournissez startsAt (ISO) ou arrivalDate + arrivalTime."
    );
  }

  const endDate = new Date(startDate.getTime() + durationHours * HOUR_MS);
  return {
    startsAt: startDate.toISOString(),
    endsAt: endDate.toISOString(),
    durationHours,
    timezone,
  };
}

/**
 * Calcule un devis exclusivement côté serveur à partir de la configuration du site et de la taille.
 * Conserve toutes les conditions tarifaires (y compris tolérance, tarif horaire sup, plafond 24h et durée max)
 * dans pricingSnapshot pour figer les règles applicables à la réservation.
 */
function calculateQuote({
  site,
  pricingConfig,
  sizeCode,
  formula = null,
  startsAt = null,
  arrivalDate = null,
  arrivalTime = null,
}) {
  if (!site) {
    throw createValidationError("SITE_NOT_FOUND", "Site introuvable.", 404);
  }
  if (site.status && site.status !== "online") {
    throw createValidationError("SITE_UNAVAILABLE", "Ce site n'est pas ouvert à la réservation.", 409);
  }

  const normalizedSize = normalizeSizeCode(sizeCode);
  if (!normalizedSize) {
    throw createValidationError("INVALID_SIZE_CODE", "Taille invalide (S, M, L ou XL).");
  }

  if (Array.isArray(site.locker_type_ids) && site.locker_type_ids.length > 0) {
    const allowedTypeId = `type_${normalizedSize}`;
    if (!site.locker_type_ids.includes(allowedTypeId)) {
      throw createValidationError("SIZE_NOT_AVAILABLE_ON_SITE", `La taille ${normalizedSize} n'est pas activée sur ce site.`);
    }
  }

  if (!pricingConfig || !pricingConfig.enabled) {
    throw createValidationError(
      "PRICING_NOT_CONFIGURED",
      `Tarif non configuré ou désactivé pour la taille ${normalizedSize} sur ce site.`,
      404
    );
  }

  let resolvedFormula;
  let amountCents;
  let durationHours;

  if (pricingConfig.pricing_mode === "fixed") {
    if (!pricingConfig.fixed_price_cents) {
      throw createValidationError("FIXED_PRICE_NOT_CONFIGURED", "Prix fixe non configuré pour cette taille.", 409);
    }
    if (!pricingConfig.fixed_duration_hours) {
      throw createValidationError("FIXED_DURATION_NOT_CONFIGURED", "Durée du prix fixe non configurée pour cette taille.", 409);
    }
    resolvedFormula = "fixed";
    amountCents = Number(pricingConfig.fixed_price_cents);
    durationHours = Number(pricingConfig.fixed_duration_hours);
  } else if (pricingConfig.pricing_mode === "packages") {
    const normalizedFormula = formula ? String(formula).trim().toLowerCase() : "";
    if (!PACKAGE_DURATIONS[normalizedFormula]) {
      throw createValidationError(
        "FORMULA_REQUIRED",
        "Formule requise pour ce site en mode forfait (2h, 4h, 6h ou 24h)."
      );
    }
    const priceColumn = `package_${normalizedFormula}_cents`;
    const priceVal = pricingConfig[priceColumn];
    if (!priceVal) {
      throw createValidationError(
        "PACKAGE_NOT_CONFIGURED",
        `Le forfait ${normalizedFormula} n'est pas configuré pour la taille ${normalizedSize}.`,
        404
      );
    }
    resolvedFormula = normalizedFormula;
    amountCents = Number(priceVal);
    durationHours = PACKAGE_DURATIONS[normalizedFormula];
  } else {
    throw createValidationError("INVALID_PRICING_MODE", "Mode tarifaire non supporté.");
  }

  const timezone = site.timezone || "Europe/Paris";
  const window = resolveReservationWindow({
    startsAt,
    arrivalDate,
    arrivalTime,
    timezone,
    durationHours,
  });

  const currency = (pricingConfig.currency || site.currency || "EUR").toUpperCase();
  const computedAt = new Date().toISOString();

  const overtimeGraceMinutes =
    pricingConfig.overtime_grace_minutes !== undefined && pricingConfig.overtime_grace_minutes !== null
      ? Number(pricingConfig.overtime_grace_minutes)
      : 10;
  const overtimeHourlyCents =
    pricingConfig.pricing_mode === "packages" && pricingConfig.overtime_hourly_cents
      ? Number(pricingConfig.overtime_hourly_cents)
      : null;
  const dailyCapCents =
    pricingConfig.pricing_mode === "packages" && pricingConfig.package_24h_cents
      ? Number(pricingConfig.package_24h_cents)
      : null;
  const maxDurationHours =
    pricingConfig.max_duration_hours !== undefined && pricingConfig.max_duration_hours !== null
      ? Number(pricingConfig.max_duration_hours)
      : 72;

  const pricingSnapshot = {
    version: 2,
    siteId: site.id,
    sitePricingId: pricingConfig.id || null,
    sizeCode: normalizedSize,
    pricingMode: pricingConfig.pricing_mode,
    formula: resolvedFormula,
    durationHours,
    amountCents,
    currency,
    timezone,
    overtimeGraceMinutes,
    overtimeHourlyCents,
    dailyCapCents,
    maxDurationHours,
    computedAt,
  };

  return {
    siteId: site.id,
    sizeCode: normalizedSize,
    pricingMode: pricingConfig.pricing_mode,
    formula: resolvedFormula,
    durationHours,
    amountCents,
    amountEuros: Math.round(amountCents) / 100,
    currency,
    startsAt: window.startsAt,
    endsAt: window.endsAt,
    timezone,
    pricingSnapshot,
  };
}

/**
 * Calcule le montant total et le supplément de dépassement à partir du pricingSnapshot figé.
 * - Mode fixe : aucune tarification horaire supplémentaire n'est appliquée.
 * - Mode forfaitaire : tolérance configurable (défaut 10 min), puis facturation horaire entamée
 *   plafonnée au tarif journalier (24h) pour chaque période de 24h depuis startsAt, jusqu'à maxDurationHours (défaut 72h).
 * - Au-delà de maxDurationHours : arrêt de la facturation automatique et passage recommandé au statut 'unclaimed'.
 * Note : calcul pur, sans aucun appel Stripe.
 */
function calculateOvertimeCharge(pricingSnapshot, startsAt, referenceTime) {
  if (!pricingSnapshot) {
    throw createValidationError("PRICING_SNAPSHOT_REQUIRED", "pricingSnapshot requis pour calculer les dépassements.");
  }

  const startMs = new Date(startsAt).getTime();
  const refMs = new Date(referenceTime).getTime();
  if (Number.isNaN(startMs) || Number.isNaN(refMs)) {
    throw createValidationError("INVALID_DATE_TIME", "Dates invalides pour le calcul de dépassement.");
  }

  const initialPriceCents = Number(pricingSnapshot.amountCents || 0);
  const initialDurationHours = Number(pricingSnapshot.durationHours || 0);
  const maxDurationHours = Number(pricingSnapshot.maxDurationHours ?? 72);
  const maxDurationMs = maxDurationHours * HOUR_MS;
  const actualElapsedMs = Math.max(0, refMs - startMs);
  const exceedsMaxDuration = actualElapsedMs > maxDurationMs;

  // Mode fixe : jamais de supplément horaire
  if (pricingSnapshot.pricingMode !== "packages") {
    return {
      pricingMode: pricingSnapshot.pricingMode,
      initialPriceCents,
      supplementCents: 0,
      totalCents: initialPriceCents,
      currency: pricingSnapshot.currency || "EUR",
      overtimeApplied: false,
      exceedsMaxDuration,
      billingStopped: exceedsMaxDuration,
      recommendedStatus: exceedsMaxDuration ? "unclaimed" : null,
      elapsedMinutes: Math.floor(actualElapsedMs / MINUTE_MS),
    };
  }

  const graceMinutes = Number(pricingSnapshot.overtimeGraceMinutes ?? 10);
  const graceMs = graceMinutes * MINUTE_MS;
  const hourlyCents = Number(pricingSnapshot.overtimeHourlyCents || 0);
  const dailyCapCents = pricingSnapshot.dailyCapCents ? Number(pricingSnapshot.dailyCapCents) : null;
  const initialDurationMs = initialDurationHours * HOUR_MS;

  // Dans le forfait initial ou la tolérance -> aucun supplément
  if (actualElapsedMs <= initialDurationMs + graceMs || hourlyCents <= 0) {
    return {
      pricingMode: "packages",
      initialPriceCents,
      supplementCents: 0,
      totalCents: initialPriceCents,
      currency: pricingSnapshot.currency || "EUR",
      overtimeApplied: false,
      exceedsMaxDuration,
      billingStopped: exceedsMaxDuration,
      recommendedStatus: exceedsMaxDuration ? "unclaimed" : null,
      elapsedMinutes: Math.floor(actualElapsedMs / MINUTE_MS),
    };
  }

  // Plafonner la durée facturable à maxDurationHours (ex: 72h)
  const billableElapsedMs = Math.min(actualElapsedMs, maxDurationMs);
  let totalCents;

  if (billableElapsedMs <= DAY_MS) {
    // Toujours dans la première période de 24h depuis le début de la réservation
    const overtimeDay1Ms = billableElapsedMs - (initialDurationMs + graceMs);
    const extraHoursDay1 = Math.ceil(overtimeDay1Ms / HOUR_MS);
    const rawDay1 = initialPriceCents + extraHoursDay1 * hourlyCents;
    totalCents = dailyCapCents ? Math.min(rawDay1, dailyCapCents) : rawDay1;
  } else {
    // Au-delà des 24 premières heures : Jour 1 plafonné au tarif journalier
    const day1Cap = dailyCapCents || initialPriceCents;
    const afterDay1Ms =
      initialDurationHours >= 24
        ? Math.max(0, billableElapsedMs - (DAY_MS + graceMs))
        : billableElapsedMs - DAY_MS;

    const fullExtraDays = Math.floor(afterDay1Ms / DAY_MS);
    const partialDayMs = afterDay1Ms % DAY_MS;

    let extraCents = fullExtraDays * day1Cap;
    if (partialDayMs > 0) {
      const partialHours = Math.ceil(partialDayMs / HOUR_MS);
      const rawPartialDay = partialHours * hourlyCents;
      extraCents += dailyCapCents ? Math.min(rawPartialDay, dailyCapCents) : rawPartialDay;
    }

    totalCents = day1Cap + extraCents;
  }

  const supplementCents = Math.max(0, totalCents - initialPriceCents);

  return {
    pricingMode: "packages",
    initialPriceCents,
    supplementCents,
    totalCents,
    currency: pricingSnapshot.currency || "EUR",
    overtimeApplied: supplementCents > 0,
    exceedsMaxDuration,
    billingStopped: exceedsMaxDuration,
    recommendedStatus: exceedsMaxDuration ? "unclaimed" : null,
    elapsedMinutes: Math.floor(actualElapsedMs / MINUTE_MS),
  };
}

async function getSitePricing(siteId) {
  const { data, error } = await supabase
    .from("site_pricing")
    .select("*")
    .eq("site_id", siteId)
    .order("size_code", { ascending: true });

  if (error) {
    throw new Error(`Unable to fetch site pricing: ${error.message}`);
  }
  return data || [];
}

async function getSitePricingBySize(siteId, sizeCode) {
  const normalizedSize = normalizeSizeCode(sizeCode);
  if (!normalizedSize) return null;

  const { data, error } = await supabase
    .from("site_pricing")
    .select("*")
    .eq("site_id", siteId)
    .eq("size_code", normalizedSize)
    .maybeSingle();

  if (error) {
    throw new Error(`Unable to fetch site pricing for size: ${error.message}`);
  }
  return data || null;
}

async function upsertSitePricing(siteId, payload) {
  const validated = validateSitePricingPayload(payload);
  const now = new Date().toISOString();

  const { data, error } = await supabase
    .from("site_pricing")
    .upsert(
      {
        site_id: siteId,
        ...validated,
        updated_at: now,
      },
      { onConflict: "site_id,size_code" }
    )
    .select()
    .single();

  if (error) {
    throw new Error(`Unable to save site pricing: ${error.message}`);
  }
  return data;
}

module.exports = {
  ALLOWED_SIZES,
  ALLOWED_PRICING_MODES,
  PACKAGE_DURATIONS,
  createValidationError,
  normalizeSizeCode,
  normalizeInternationalPhone,
  validateSitePricingPayload,
  validateCustomerInfo,
  zonedLocalToUtcDate,
  resolveReservationWindow,
  calculateQuote,
  calculateOvertimeCharge,
  getSitePricing,
  getSitePricingBySize,
  upsertSitePricing,
};
