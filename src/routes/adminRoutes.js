const express = require("express");
const supabase = require("../config/supabase");
const { requireRole } = require("../middleware/adminAuth");
const {
  computeKpis,
  getFullDataset,
  subscribeEvents,
} = require("../services/adminDatasetService");
const lotService = require("../services/adminLotService");
const pricingService = require("../services/pricingService");
const bookingService = require("../services/bookingService");

const router = express.Router();

const requireAdminOnly = requireRole("super_admin", "admin");
const requireOperator = requireRole("super_admin", "admin", "operator");
const requireTechnician = requireRole("super_admin", "admin", "operator", "technician");

// ---------------- CORE / HEALTH / DATASET / KPIS / SSE ----------------

router.get("/me", (req, res) => {
  return res.json({ success: true, user: req.adminUser });
});

router.get("/health", async (req, res) => {
  try {
    const { error } = await supabase
      .from("bookings")
      .select("id", { count: "exact", head: true });
    if (error) {
      return res.status(500).json({ success: false, supabase: "error", error: error.message });
    }
    return res.json({
      success: true,
      supabase: "connected",
      user: req.adminUser,
      timestamp: new Date().toISOString(),
    });
  } catch (err) {
    return res.status(500).json({ success: false, supabase: "error", error: err.message });
  }
});

router.get("/dataset", async (req, res) => {
  try {
    const dataset = await getFullDataset();
    return res.json(dataset);
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

router.get("/kpis", async (req, res) => {
  try {
    const siteId = req.query.siteId ? String(req.query.siteId) : "all";
    const dataset = await getFullDataset();
    return res.json(computeKpis(dataset, siteId));
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

router.get("/events", (req, res) => {
  res.setHeader("Content-Type", "text/event-stream");
  res.setHeader("Cache-Control", "no-cache");
  res.setHeader("Connection", "keep-alive");
  res.flushHeaders?.();

  res.write(`event: connected\ndata: ${JSON.stringify({ ok: true })}\n\n`);
  const heartbeat = setInterval(() => {
    try {
      res.write(": ping\n\n");
    } catch {
      clearInterval(heartbeat);
    }
  }, 25000);

  const unsubscribe = subscribeEvents(res);
  req.on("close", () => {
    clearInterval(heartbeat);
    unsubscribe();
  });
});

// ---------------- LOT 1 : SITES, MURS, TYPES & CASIERS ----------------

router.get("/sites", async (req, res) => {
  try {
    const dataset = await getFullDataset();
    return res.json(dataset.sites);
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

router.post("/sites", requireAdminOnly, async (req, res) => {
  try {
    const created = await lotService.createSiteWithSetup(req.body, req.adminUser);
    return res.status(201).json(created);
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

router.patch("/sites/:id", requireAdminOnly, async (req, res) => {
  try {
    const updated = await lotService.updateSiteById(req.params.id, req.body || {}, req.adminUser);
    return res.json(updated);
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

router.post("/sites/:id/duplicate", requireAdminOnly, async (req, res) => {
  try {
    const clone = await lotService.duplicateSiteById(
      req.params.id,
      req.body?.name,
      req.adminUser,
    );
    return res.status(201).json(clone);
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

router.put("/sites/:id/layout", requireAdminOnly, async (req, res) => {
  try {
    const result = await lotService.saveSiteLayout(
      req.params.id,
      req.body?.cells || [],
      req.adminUser,
    );
    return res.json(result);
  } catch (err) {
    return res.status(err.statusCode || 500).json({
      success: false,
      error: err.code || err.message,
      message: err.message,
    });
  }
});

router.get("/sites/:id/pricing", async (req, res) => {
  try {
    const pricing = await pricingService.getSitePricing(req.params.id);
    return res.json({ success: true, pricing });
  } catch (err) {
    return res.status(err.statusCode || 500).json({
      success: false,
      error: err.code || err.message,
      message: err.message,
    });
  }
});

router.put("/sites/:id/pricing/:sizeCode", requireAdminOnly, async (req, res) => {
  try {
    const saved = await pricingService.upsertSitePricing(req.params.id, {
      ...(req.body || {}),
      sizeCode: req.params.sizeCode,
    });
    return res.json({ success: true, pricing: saved });
  } catch (err) {
    return res.status(err.statusCode || 500).json({
      success: false,
      error: err.code || err.message,
      message: err.message,
    });
  }
});

router.get("/locker-types", async (req, res) => {
  try {
    const dataset = await getFullDataset();
    return res.json(dataset.lockerTypes);
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

router.patch("/locker-types/:id", requireAdminOnly, async (req, res) => {
  try {
    const updated = await lotService.updateLockerType(req.params.id, req.body || {});
    return res.json(updated);
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

router.get("/lockers", async (req, res) => {
  try {
    const dataset = await getFullDataset();
    return res.json(dataset.lockers);
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

router.patch("/lockers/:id", requireTechnician, async (req, res) => {
  try {
    const updated = await lotService.updateLockerById(req.params.id, req.body || {}, req.adminUser);
    return res.json(updated);
  } catch (err) {
    return res.status(err.statusCode || 500).json({
      success: false,
      error: err.code || err.message,
      message: err.message,
    });
  }
});

router.patch("/lockers/:id/status", requireTechnician, async (req, res) => {
  try {
    const updated = await lotService.updateLockerById(
      req.params.id,
      { status: req.body?.status },
      req.adminUser,
    );
    return res.json(updated);
  } catch (err) {
    return res.status(err.statusCode || 500).json({
      success: false,
      error: err.code || err.message,
      message: err.message,
    });
  }
});

router.post("/lockers/:id/command", requireTechnician, async (req, res) => {
  try {
    const result = await lotService.runLockerRemoteCommand(
      req.params.id,
      req.body?.command,
      req.adminUser,
    );
    return res.json(result);
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

// ---------------- LOT 2 : RÉSERVATIONS, CLIENTS, PAIEMENTS, TARIFS ----------------

router.get("/bookings", async (req, res) => {
  try {
    const dataset = await getFullDataset();
    return res.json(dataset.bookings);
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

router.patch("/bookings/:id/status", requireOperator, async (req, res) => {
  try {
    const updated = await lotService.updateBookingStatusById(
      req.params.id,
      req.body?.status,
      req.adminUser,
    );
    return res.json(updated);
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

router.post("/bookings/:id/unclaimed", requireOperator, async (req, res) => {
  try {
    const result = await bookingService.markBookingUnclaimed(req.params.id, {
      reason: req.body?.reason,
      adminUser: req.adminUser,
    });
    return res.json({ success: true, ...result });
  } catch (err) {
    return res.status(err.statusCode || 500).json({
      success: false,
      error: err.code || err.message,
      message: err.message,
    });
  }
});

router.post("/bookings/:id/confirm-retrieval", requireOperator, async (req, res) => {
  try {
    const result = await bookingService.confirmUnclaimedRetrieval(req.params.id, {
      adminUser: req.adminUser,
      notes: req.body?.notes,
    });
    return res.json(result);
  } catch (err) {
    return res.status(err.statusCode || 500).json({
      success: false,
      error: err.code || err.message,
      message: err.message,
    });
  }
});

router.get("/users", async (req, res) => {
  try {
    const dataset = await getFullDataset();
    return res.json(dataset.users);
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

router.get("/payments", async (req, res) => {
  try {
    const dataset = await getFullDataset();
    return res.json(dataset.payments);
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

router.get("/pricing", async (req, res) => {
  try {
    const dataset = await getFullDataset();
    return res.json(dataset.pricing);
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

router.post("/pricing", requireAdminOnly, async (req, res) => {
  try {
    const created = await lotService.createPricingRule(req.body || {}, req.adminUser);
    return res.status(201).json(created);
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

router.patch("/pricing/:id", requireAdminOnly, async (req, res) => {
  try {
    const updated = await lotService.updatePricingRule(req.params.id, req.body || {}, req.adminUser);
    return res.json(updated);
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

// ---------------- LOT 3 : INCIDENTS, MAINTENANCE, MATÉRIEL, NOTIFS, CONFIG ----------------

router.get("/incidents", async (req, res) => {
  try {
    const dataset = await getFullDataset();
    return res.json(dataset.incidents);
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

router.post("/incidents", requireTechnician, async (req, res) => {
  try {
    const created = await lotService.createIncident(req.body || {}, req.adminUser);
    return res.status(201).json(created);
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

router.patch("/incidents/:id", requireTechnician, async (req, res) => {
  try {
    const updated = await lotService.updateIncident(req.params.id, req.body || {}, req.adminUser);
    return res.json(updated);
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

router.get("/maintenance", async (req, res) => {
  try {
    const dataset = await getFullDataset();
    return res.json(dataset.maintenance);
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

router.post("/maintenance", requireTechnician, async (req, res) => {
  try {
    const created = await lotService.createMaintenanceTask(req.body || {}, req.adminUser);
    return res.status(201).json(created);
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

router.patch("/maintenance/:id", requireTechnician, async (req, res) => {
  try {
    const updated = await lotService.updateMaintenanceTask(req.params.id, req.body || {});
    return res.json(updated);
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

router.get("/equipment", async (req, res) => {
  try {
    const dataset = await getFullDataset();
    return res.json(dataset.equipment);
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

router.post("/equipment/:id/diagnostic", requireTechnician, async (req, res) => {
  try {
    const result = await lotService.runEquipmentDiagnostic(req.params.id, req.adminUser);
    return res.json(result);
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

router.get("/notifications", async (req, res) => {
  try {
    const dataset = await getFullDataset();
    return res.json(dataset.notifications);
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

router.patch("/notifications/:id", requireOperator, async (req, res) => {
  try {
    const updated = await lotService.updateNotificationRule(req.params.id, req.body || {});
    return res.json(updated);
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

router.get("/config", async (req, res) => {
  try {
    const dataset = await getFullDataset();
    return res.json(dataset.config);
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

router.patch("/config", requireAdminOnly, async (req, res) => {
  try {
    const updated = await lotService.updatePlatformConfig(req.body || {}, req.adminUser);
    return res.json(updated);
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

router.get("/activity", async (req, res) => {
  try {
    const dataset = await getFullDataset();
    return res.json(dataset.activity);
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

module.exports = router;
