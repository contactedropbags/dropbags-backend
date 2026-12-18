const DEFAULT_LOCKER_TYPES = [
  {
    id: "type_S",
    code: "S",
    name: "Petit",
    dimensions: { width: 300, height: 350, depth: 500 },
    color: "var(--info)",
    icon: "Backpack",
    cellSpan: { cols: 1, rows: 1 },
    order: 1,
    available: true,
    features: ["Sac à dos", "Ordinateur portable"],
    pricing: { hourly: 2.5, dailyCap: 12.5, minMinutes: 60, maxHours: 72 },
  },
  {
    id: "type_M",
    code: "M",
    name: "Moyen",
    dimensions: { width: 400, height: 500, depth: 600 },
    color: "var(--success)",
    icon: "Briefcase",
    cellSpan: { cols: 1, rows: 2 },
    order: 2,
    available: true,
    features: ["Bagage cabine", "Casque"],
    pricing: { hourly: 3, dailyCap: 15, minMinutes: 60, maxHours: 72 },
  },
  {
    id: "type_L",
    code: "L",
    name: "Grand",
    dimensions: { width: 500, height: 700, depth: 700 },
    color: "var(--primary)",
    icon: "Luggage",
    cellSpan: { cols: 2, rows: 2 },
    order: 3,
    available: true,
    features: ["Valise soute", "2 sacs"],
    pricing: { hourly: 4, dailyCap: 20, minMinutes: 60, maxHours: 96 },
  },
  {
    id: "type_XL",
    code: "XL",
    name: "Très grand",
    dimensions: { width: 700, height: 1000, depth: 800 },
    color: "var(--warning)",
    icon: "Package",
    cellSpan: { cols: 2, rows: 3 },
    order: 4,
    available: true,
    features: ["Skis", "Poussette", "Bagage spécial"],
    pricing: { hourly: 5.5, dailyCap: 28, minMinutes: 60, maxHours: 120 },
  },
];

function mapLockerType(row) {
  return {
    id: row.id,
    code: row.code,
    name: row.name,
    dimensions: row.dimensions || { width: 400, height: 500, depth: 600 },
    color: row.color || "var(--primary)",
    icon: row.icon || "Luggage",
    cellSpan: row.cell_span || { cols: 1, rows: 1 },
    order: Number(row.order ?? 0),
    available: Boolean(row.available ?? true),
    features: Array.isArray(row.features) ? row.features : [],
    pricing: row.pricing || { hourly: 3, dailyCap: 15, minMinutes: 60, maxHours: 72 },
  };
}

function mapSite(row) {
  return {
    id: String(row.id),
    name: row.name || "Site DropBags",
    city: row.city || "",
    address: row.address || "",
    status: row.status || "online",
    lat: Number(row.lat ?? 43.6),
    lng: Number(row.lng ?? 5.5),
    timezone: row.timezone || "Europe/Paris",
    currency: row.currency || "EUR",
    vatRate: Number(row.vat_rate ?? 20),
    openingHours: row.opening_hours || { always: true, days: [], exceptions: [] },
    lastActivityAt: row.last_activity_at || row.created_at || new Date().toISOString(),
    createdAt: row.created_at || new Date().toISOString(),
    lockerTypeIds: Array.isArray(row.locker_type_ids)
      ? row.locker_type_ids
      : ["type_S", "type_M", "type_L", "type_XL"],
    pricingRuleIds: Array.isArray(row.pricing_rule_ids) ? row.pricing_rule_ids : [],
  };
}

function mapWall(row) {
  return {
    id: String(row.id),
    siteId: String(row.site_id),
    name: row.name || "Mur principal",
    columns: Number(row.columns ?? 8),
    rows: Number(row.rows ?? 4),
    depth: Number(row.depth ?? 800),
  };
}

function mapLocker(row) {
  return {
    id: String(row.id),
    siteId: String(row.site_id),
    number: String(row.number),
    status: row.status || "available",
    physical: row.physical || {
      wallId: row.wall_id ? String(row.wall_id) : "",
      column: 1,
      row: 1,
      dimensions: { width: 400, height: 500, depth: 600 },
    },
    commercial: row.commercial || {
      typeId: "type_M",
      priceOverride: null,
      bookable: true,
      maxHours: 72,
    },
    technical: row.technical || {
      hardwareId: "",
      lock: "Keynius",
      controller: "Keynius",
      sensor: "Optique",
      qrReader: true,
      rfid: false,
      firmware: "1.0.0",
      connected: true,
      lastSeen: new Date().toISOString(),
      signal: 100,
    },
    visual: row.visual || {},
    currentBookingId: row.current_booking_id ? String(row.current_booking_id) : null,
    lastOpenedAt: row.last_opened_at || null,
    lastClosedAt: row.last_closed_at || null,
    occupiedSince: row.occupied_since || null,
  };
}

function mapPricingRule(row) {
  return {
    id: String(row.id),
    name: row.name || "Tarif standard",
    scope: row.scope || { siteIds: "all", typeCodes: "all" },
    hourly: Number(row.hourly ?? 3),
    dailyCap: Number(row.daily_cap ?? 15),
    minMinutes: Number(row.min_minutes ?? 60),
    maxHours: Number(row.max_hours ?? 72),
    freeMinutes: Number(row.free_minutes ?? 15),
    promo: row.promo || null,
    active: Boolean(row.active ?? true),
  };
}

function mapBookingStatus(rawStatus) {
  const s = String(rawStatus || "pending").toLowerCase();
  if (s === "active" || s === "authorized") return "active";
  if (s === "closed" || s === "paid" || s === "completed") return "completed";
  if (s === "cancelled") return "cancelled";
  if (s === "expired") return "expired";
  if (s === "refunded") return "refunded";
  return "pending";
}

function mapBooking(row) {
  const startAt =
    row.checkInTime ||
    row.arrival_date ||
    row.arrival_time ||
    row.created_at ||
    new Date().toISOString();
  const endAt =
    row.checkOutTime ||
    row.expiresAt ||
    row.arrivalWindowEnd ||
    startAt;

  return {
    id: String(row.id),
    reference: `DB-${row.id}`,
    siteId: row.site_id ? String(row.site_id) : "default",
    lockerId: row.locker_id
      ? String(row.locker_id)
      : row.locker_number
        ? `locker_${row.locker_number}`
        : "",
    userId: row.email ? `usr_${String(row.email).toLowerCase()}` : `usr_${row.id}`,
    status: mapBookingStatus(row.status),
    startAt: String(startAt),
    endAt: String(endAt),
    amount: Number(row.price ?? 0),
    paid: Boolean(row.paymentCapturedAt || row.status === "paid" || row.status === "closed"),
    openings: row.checkInTime ? 1 : 0,
  };
}

function deriveUsersFromBookings(bookingRows) {
  const byEmail = new Map();
  for (const row of bookingRows) {
    const email = String(row.email || "").trim().toLowerCase();
    if (!email) continue;
    const existing = byEmail.get(email);
    const fullName = [row.first_name, row.last_name].filter(Boolean).join(" ").trim();
    const amount = Number(row.price ?? 0);
    const createdAt = row.arrival_date || row.expiresAt || new Date().toISOString();

    if (!existing) {
      byEmail.set(email, {
        id: `usr_${email}`,
        name: fullName || email,
        email,
        phone: row.phone || "",
        createdAt: String(createdAt),
        bookings: 1,
        spent: amount,
        incidents: 0,
        status: "active",
      });
    } else {
      existing.bookings += 1;
      existing.spent += amount;
      if (!existing.name || existing.name === email) {
        if (fullName) existing.name = fullName;
      }
      if (!existing.phone && row.phone) existing.phone = row.phone;
    }
  }
  return Array.from(byEmail.values());
}

function derivePaymentsFromBookings(bookingRows) {
  return bookingRows
    .filter((row) => row.payment_intent_id || row.price != null)
    .map((row) => {
      const captured = Boolean(
        row.paymentCapturedAt || row.status === "paid" || row.status === "closed",
      );
      const status =
        row.status === "refunded"
          ? "refunded"
          : row.status === "failed"
            ? "failed"
            : captured
              ? "captured"
              : "captured";
      return {
        id: String(row.payment_intent_id || `pay_${row.id}`),
        bookingRef: `DB-${row.id}`,
        siteId: row.site_id ? String(row.site_id) : "default",
        amount: Number(row.price ?? 0),
        method: "card",
        status,
        createdAt: String(
          row.paymentCapturedAt || row.checkOutTime || row.arrival_date || new Date().toISOString(),
        ),
      };
    });
}

function mapIncident(row) {
  return {
    id: String(row.id),
    siteId: String(row.site_id),
    lockerId: row.locker_id ? String(row.locker_id) : null,
    title: row.title || "Incident",
    category: row.category || "hardware",
    severity: row.severity || "medium",
    status: row.status || "open",
    createdAt: row.created_at || new Date().toISOString(),
    assignee: row.assignee || null,
  };
}

function mapMaintenance(row) {
  return {
    id: String(row.id),
    siteId: String(row.site_id),
    lockerId: row.locker_id ? String(row.locker_id) : null,
    type: row.type || "corrective",
    title: row.title || "Intervention",
    technician: row.technician || "",
    scheduledAt: row.scheduled_at || row.created_at || new Date().toISOString(),
    status: row.status || "planned",
    cost: Number(row.cost ?? 0),
    parts: Array.isArray(row.parts) ? row.parts : [],
  };
}

function mapEquipment(row) {
  return {
    id: String(row.id),
    siteId: String(row.site_id),
    category: row.category || "controller",
    name: row.name || "Équipement",
    vendor: row.vendor || "",
    model: row.model || "",
    serial: row.serial || "",
    firmware: row.firmware || "",
    ip: row.ip || "",
    status: row.status || "ok",
    installedAt: row.installed_at || new Date().toISOString(),
    lastMaintenanceAt: row.last_maintenance_at || new Date().toISOString(),
  };
}

function mapActivityEvent(row) {
  return {
    id: String(row.id),
    at: row.at || row.created_at || new Date().toISOString(),
    actor: row.actor || "Système",
    actorRole: row.actor_role || "system",
    action: row.action || "",
    siteId: row.site_id ? String(row.site_id) : null,
    lockerId: row.locker_id ? String(row.locker_id) : null,
    result: row.result || "success",
    details: row.details || undefined,
  };
}

function mapAccessLogToActivity(row) {
  return {
    id: `alog_${row.id}`,
    at: row.created_at || new Date().toISOString(),
    actor: row.source || "terminal",
    actorRole: "system",
    action: `Accès porte (${row.method || "qr"})`,
    siteId: null,
    lockerId: null,
    result: row.allowed ? "success" : "failure",
    details: row.reason || (row.door_opened ? "Porte ouverte" : "Accès refusé"),
  };
}

function mapNotificationRule(row) {
  return {
    id: String(row.id),
    event: row.event || "",
    channels: row.channels || { dashboard: true, email: false, sms: false, webhook: false },
    severity: row.severity || "medium",
    enabled: Boolean(row.enabled ?? true),
  };
}

function mapTemplate(row) {
  return {
    id: String(row.id),
    name: row.name || "",
    description: row.description || "",
    lockerCount: Number(row.locker_count ?? 0),
    composition: Array.isArray(row.composition) ? row.composition : [],
  };
}

function mapConfig(row) {
  if (!row) {
    return {
      brandName: "DropBags",
      currency: "EUR",
      vatRate: 20,
      locale: "fr-FR",
      supportEmail: "",
      apiBaseUrl: process.env.BASE_URL || "",
      realtimeUrl: "",
      mode: "simple",
    };
  }
  return {
    brandName: row.brand_name || "DropBags",
    currency: row.currency || "EUR",
    vatRate: Number(row.vat_rate ?? 20),
    locale: row.locale || "fr-FR",
    supportEmail: row.support_email || "",
    apiBaseUrl: row.api_base_url || process.env.BASE_URL || "",
    realtimeUrl: row.realtime_url || "",
    mode: row.mode === "advanced" ? "advanced" : "simple",
  };
}

module.exports = {
  DEFAULT_LOCKER_TYPES,
  mapLockerType,
  mapSite,
  mapWall,
  mapLocker,
  mapPricingRule,
  mapBooking,
  deriveUsersFromBookings,
  derivePaymentsFromBookings,
  mapIncident,
  mapMaintenance,
  mapEquipment,
  mapActivityEvent,
  mapAccessLogToActivity,
  mapNotificationRule,
  mapTemplate,
  mapConfig,
};
