const express = require("express");
const pricingService = require("../services/pricingService");
const availabilityService = require("../services/availabilityService");
const bookingService = require("../services/bookingService");

const router = express.Router();

function handleError(res, err) {
  const status = err.statusCode || 500;
  return res.status(status).json({
    success: false,
    error: err.code || "SERVER_ERROR",
    message: err.message || "Erreur interne.",
    ...(err.details ? { details: err.details } : {}),
  });
}

/**
 * GET /api/sites
 * Liste publique des sites en ligne, tailles activées et tarifs configurés.
 */
router.get("/sites", async (req, res) => {
  try {
    const sites = await availabilityService.listPublicSites();
    return res.json({ success: true, sites });
  } catch (err) {
    return handleError(res, err);
  }
});

/**
 * GET /api/sites/:siteId/availability
 * Query params:
 *   - startsAt & endsAt (ISO) + optionnel sizeCode
 *   - OU arrivalDate (YYYY-MM-DD), arrivalTime (HH:mm), sizeCode, formula (si mode packages)
 */
router.get("/sites/:siteId/availability", async (req, res) => {
  try {
    const { siteId } = req.params;
    const { startsAt, endsAt, arrivalDate, arrivalTime, sizeCode, formula } = req.query;

    let resolvedStartsAt = startsAt;
    let resolvedEndsAt = endsAt;

    if (!resolvedEndsAt) {
      const site = await availabilityService.getSiteById(siteId);
      const pricingConfig = sizeCode
        ? await pricingService.getSitePricingBySize(siteId, sizeCode)
        : null;
      const quote = pricingService.calculateQuote({
        site,
        pricingConfig,
        sizeCode,
        formula,
        startsAt,
        arrivalDate,
        arrivalTime,
      });
      resolvedStartsAt = quote.startsAt;
      resolvedEndsAt = quote.endsAt;
    }

    const availability = await availabilityService.getSiteAvailability({
      siteId,
      startsAt: resolvedStartsAt,
      endsAt: resolvedEndsAt,
      sizeCode: sizeCode || null,
    });

    return res.json({ success: true, ...availability });
  } catch (err) {
    return handleError(res, err);
  }
});

/**
 * POST /api/quotes
 * Calcule un devis exclusivement côté backend à partir de la configuration du site.
 */
router.post("/quotes", async (req, res) => {
  try {
    const { siteId, sizeCode, formula, startsAt, arrivalDate, arrivalTime } = req.body || {};
    if (!siteId) {
      return res.status(400).json({
        success: false,
        error: "SITE_ID_REQUIRED",
        message: "siteId est requis.",
      });
    }

    const site = await availabilityService.getSiteById(siteId);
    const pricingConfig = await pricingService.getSitePricingBySize(siteId, sizeCode);
    const quote = pricingService.calculateQuote({
      site,
      pricingConfig,
      sizeCode,
      formula,
      startsAt,
      arrivalDate,
      arrivalTime,
    });

    const availability = await availabilityService.getSiteAvailability({
      siteId,
      startsAt: quote.startsAt,
      endsAt: quote.endsAt,
      sizeCode: quote.sizeCode,
    });
    const sizeAvail = availability.sizes[0] || { available: false, availableCount: 0, total: 0 };

    return res.json({
      success: true,
      quote,
      availability: sizeAvail,
    });
  } catch (err) {
    return handleError(res, err);
  }
});

/**
 * POST /api/reservations
 * Crée une réservation provisoire (pending_payment) avec blocage temporaire atomique du casier
 * et sauvegarde immuable du tarif calculé (pricing_snapshot), prête pour le futur tunnel Stripe Checkout (LOT 3).
 */
router.post("/reservations", async (req, res) => {
  try {
    const {
      siteId,
      sizeCode,
      formula,
      startsAt,
      arrivalDate,
      arrivalTime,
      firstName,
      lastName,
      email,
      phone,
      holdTtlMs,
    } = req.body || {};

    if (!siteId) {
      return res.status(400).json({
        success: false,
        error: "SITE_ID_REQUIRED",
        message: "siteId est requis.",
      });
    }

    const customerCheck = pricingService.validateCustomerInfo({
      firstName,
      lastName,
      email,
      phone,
    });
    if (!customerCheck.valid) {
      return res.status(400).json({
        success: false,
        error: "INVALID_CUSTOMER_INFO",
        message: "Coordonnées client invalides.",
        details: customerCheck.errors,
      });
    }

    const site = await availabilityService.getSiteById(siteId);
    const pricingConfig = await pricingService.getSitePricingBySize(siteId, sizeCode);
    const quote = pricingService.calculateQuote({
      site,
      pricingConfig,
      sizeCode,
      formula,
      startsAt,
      arrivalDate,
      arrivalTime,
    });

    const holdResult = await bookingService.createBookingWithLockerHold({
      siteId: site.id,
      sizeCode: quote.sizeCode,
      startsAt: quote.startsAt,
      endsAt: quote.endsAt,
      holdTtlMs: holdTtlMs || undefined,
      email: customerCheck.normalized.email,
      phone: customerCheck.normalized.phone,
      firstName: customerCheck.normalized.firstName,
      lastName: customerCheck.normalized.lastName,
      formula: quote.formula,
      amountCents: quote.amountCents,
      currency: quote.currency,
      pricingSnapshot: quote.pricingSnapshot,
    });

    if (holdResult.error) {
      const status =
        holdResult.error === "NO_LOCKER_AVAILABLE" || holdResult.error === "LOCKER_PERIOD_CONFLICT"
          ? 409
          : 400;
      return res.status(status).json({
        success: false,
        error: holdResult.error,
        message:
          holdResult.error === "NO_LOCKER_AVAILABLE"
            ? "Aucun casier disponible pour cette taille sur la période demandée."
            : holdResult.error === "LOCKER_PERIOD_CONFLICT"
              ? "Ce créneau est déjà réservé, veuillez réessayer."
              : holdResult.error,
      });
    }

    return res.status(201).json({
      success: true,
      reservation: {
        id: holdResult.booking.id,
        status: holdResult.booking.status,
        siteId: holdResult.booking.site_id,
        lockerId: holdResult.booking.locker_id,
        lockerNumber: holdResult.booking.locker_number,
        sizeCode: holdResult.booking.size_code,
        formula: holdResult.booking.formula,
        startsAt: holdResult.booking.starts_at,
        endsAt: holdResult.booking.ends_at,
        holdExpiresAt: holdResult.holdExpiresAt,
        amountCents: holdResult.booking.amount_cents,
        currency: holdResult.booking.currency,
        pricingSnapshot: holdResult.booking.pricing_snapshot,
      },
    });
  } catch (err) {
    return handleError(res, err);
  }
});

module.exports = router;
