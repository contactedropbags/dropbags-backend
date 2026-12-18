const supabase = require("../config/supabase");
const {
  DEFAULT_LOCKER_TYPES,
  derivePaymentsFromBookings,
  deriveUsersFromBookings,
  mapAccessLogToActivity,
  mapActivityEvent,
  mapBooking,
  mapConfig,
  mapEquipment,
  mapIncident,
  mapLocker,
  mapLockerType,
  mapMaintenance,
  mapNotificationRule,
  mapPricingRule,
  mapSite,
  mapTemplate,
  mapWall,
} = require("./adminMapper");

const sseClients = new Set();

function subscribeEvents(res) {
  sseClients.add(res);
  return () => {
    sseClients.delete(res);
  };
}

function emitAdminEvent(eventName, payload) {
  const frame = `event: ${eventName}\ndata: ${JSON.stringify(payload)}\n\n`;
  for (const client of sseClients) {
    try {
      client.write(frame);
    } catch {
      sseClients.delete(client);
    }
  }
}

async function safeSelect(table, orderBy) {
  try {
    let query = supabase.from(table).select("*");
    if (orderBy) {
      query = query.order(orderBy.column, { ascending: Boolean(orderBy.ascending) });
    }
    const { data, error } = await query;
    if (error) {
      return [];
    }
    return data || [];
  } catch {
    return [];
  }
}

async function getFullDataset() {
  const [
    siteRows,
    wallRows,
    lockerTypeRows,
    lockerRows,
    bookingRows,
    pricingRows,
    incidentRows,
    maintenanceRows,
    equipmentRows,
    activityRows,
    accessLogRows,
    notificationRows,
    templateRows,
    configRows,
  ] = await Promise.all([
    safeSelect("sites", { column: "created_at", ascending: true }),
    safeSelect("walls", { column: "created_at", ascending: true }),
    safeSelect("locker_types", { column: "order", ascending: true }),
    safeSelect("lockers", { column: "number", ascending: true }),
    safeSelect("bookings", { column: "id", ascending: false }),
    safeSelect("pricing_rules", { column: "created_at", ascending: true }),
    safeSelect("incidents", { column: "created_at", ascending: false }),
    safeSelect("maintenance_tasks", { column: "scheduled_at", ascending: false }),
    safeSelect("equipment", { column: "name", ascending: true }),
    safeSelect("activity_events", { column: "at", ascending: false }),
    safeSelect("access_logs", { column: "created_at", ascending: false }),
    safeSelect("notification_rules", { column: "created_at", ascending: true }),
    safeSelect("site_templates", { column: "created_at", ascending: true }),
    safeSelect("platform_config"),
  ]);

  const lockerTypes =
    lockerTypeRows.length > 0 ? lockerTypeRows.map(mapLockerType) : DEFAULT_LOCKER_TYPES;

  const activity = [
    ...activityRows.map(mapActivityEvent),
    ...accessLogRows.map(mapAccessLogToActivity),
  ].sort((a, b) => new Date(b.at).getTime() - new Date(a.at).getTime());

  return {
    sites: siteRows.map(mapSite),
    walls: wallRows.map(mapWall),
    lockerTypes,
    lockers: lockerRows.map(mapLocker),
    bookings: bookingRows.map(mapBooking),
    users: deriveUsersFromBookings(bookingRows),
    payments: derivePaymentsFromBookings(bookingRows),
    incidents: incidentRows.map(mapIncident),
    maintenance: maintenanceRows.map(mapMaintenance),
    equipment: equipmentRows.map(mapEquipment),
    activity,
    pricing: pricingRows.map(mapPricingRule),
    notifications: notificationRows.map(mapNotificationRule),
    templates: templateRows.map(mapTemplate),
    config: mapConfig(configRows[0] || null),
  };
}

function computeKpis(data, siteId = "all") {
  const lockers =
    siteId === "all" ? data.lockers : data.lockers.filter((l) => l.siteId === siteId);
  const bookings =
    siteId === "all" ? data.bookings : data.bookings.filter((b) => b.siteId === siteId);
  const incidents =
    siteId === "all" ? data.incidents : data.incidents.filter((i) => i.siteId === siteId);
  const now = Date.now();
  const today = bookings.filter((b) => now - new Date(b.startAt).getTime() < 86400000);
  const month = bookings.filter((b) => now - new Date(b.startAt).getTime() < 30 * 86400000);
  const occupied = lockers.filter((l) =>
    ["occupied", "open", "reserved"].includes(l.status),
  ).length;
  const available = lockers.filter((l) => l.status === "available").length;
  const oos = lockers.filter((l) =>
    ["out_of_service", "error", "offline", "maintenance"].includes(l.status),
  ).length;
  const revenueMonth = month.filter((b) => b.paid).reduce((s, b) => s + b.amount, 0);
  const durations = bookings
    .map((b) => (new Date(b.endAt).getTime() - new Date(b.startAt).getTime()) / 3600000)
    .filter((d) => Number.isFinite(d) && d >= 0);

  return {
    revenueToday: Math.round(today.reduce((s, b) => s + b.amount, 0) * 100) / 100,
    revenueMonth: Math.round(revenueMonth * 100) / 100,
    bookingsToday: today.length,
    lockersOccupied: occupied,
    lockersAvailable: available,
    lockersOutOfService: oos,
    occupancyRate: lockers.length ? Math.round((occupied / lockers.length) * 100) : 0,
    incidentsOpen: incidents.filter((i) => i.status !== "resolved").length,
    openingsToday: today.reduce((s, b) => s + b.openings, 0),
    activeRentals: bookings.filter((b) => b.status === "active").length,
    averageBasket: bookings.length
      ? Math.round((bookings.reduce((s, b) => s + b.amount, 0) / bookings.length) * 100) / 100
      : 0,
    averageDurationH: durations.length
      ? Math.round((durations.reduce((s, d) => s + d, 0) / durations.length) * 10) / 10
      : 0,
  };
}

async function logActivityEvent(entry) {
  try {
    await supabase.from("activity_events").insert([
      {
        actor: entry.actor || "Administrateur",
        actor_role: entry.actorRole || "admin",
        action: entry.action,
        site_id: entry.siteId || null,
        locker_id: entry.lockerId || null,
        result: entry.result || "success",
        details: entry.details || null,
      },
    ]);
  } catch {
    // Best effort: ne doit pas bloquer l'action métier si table absente avant migration Lot 3
  }
}

module.exports = {
  getFullDataset,
  computeKpis,
  logActivityEvent,
  subscribeEvents,
  emitAdminEvent,
};
