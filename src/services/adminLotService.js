const supabase = require("../config/supabase");
const keyniusService = require("./keyniusService");
const { emitAdminEvent, logActivityEvent } = require("./adminDatasetService");
const {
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
  mapWall,
} = require("./adminMapper");

// ---------------- LOT 1 : SITES, MURS, TYPES & CASIERS ----------------

async function createSiteWithSetup(payload, adminUser) {
  const {
    name,
    city = "",
    address = "",
    status = "online",
    lat = 43.6,
    lng = 5.5,
    timezone = "Europe/Paris",
    currency = "EUR",
    vatRate = 20,
    openingHours = { always: true, days: [], exceptions: [] },
    lockerTypeIds = ["type_S", "type_M", "type_L", "type_XL"],
    wall: wallPayload,
    composition,
    pricingRule,
    equipmentNames,
  } = payload || {};

  const { data: siteRow, error: siteErr } = await supabase
    .from("sites")
    .insert([
      {
        name: name || "Nouveau site",
        city,
        address,
        status,
        lat,
        lng,
        timezone,
        currency,
        vat_rate: vatRate,
        opening_hours: openingHours,
        locker_type_ids: lockerTypeIds,
        pricing_rule_ids: [],
      },
    ])
    .select()
    .single();

  if (siteErr) throw new Error(siteErr.message);

  // Créer le mur principal si demandé
  const columns = Number(wallPayload?.columns ?? 8);
  const depth = Number(wallPayload?.depth ?? 800);
  const totalRequested = composition
    ? Object.values(composition).reduce((a, b) => a + Number(b || 0), 0)
    : 0;
  const rows = Number(
    wallPayload?.rows ?? Math.max(4, Math.ceil(totalRequested / Math.max(1, columns))),
  );

  const { data: wallRow, error: wallErr } = await supabase
    .from("walls")
    .insert([
      {
        site_id: siteRow.id,
        name: wallPayload?.name || "Mur principal",
        columns,
        rows,
        depth,
      },
    ])
    .select()
    .single();

  if (wallErr) throw new Error(wallErr.message);

  // Créer les casiers si une composition initiale est fournie
  if (composition && totalRequested > 0) {
    const { data: typesData } = await supabase.from("locker_types").select("*");
    const typesByCode = new Map((typesData || []).map((t) => [t.code, t]));

    const lockersToInsert = [];
    let idx = 0;
    for (const [code, rawCount] of Object.entries(composition)) {
      const count = Number(rawCount || 0);
      const t = typesByCode.get(code);
      for (let i = 1; i <= count; i++) {
        const col = (idx % columns) + 1;
        const row = Math.floor(idx / columns) + 1;
        idx += 1;
        lockersToInsert.push({
          site_id: siteRow.id,
          wall_id: wallRow.id,
          number: `${code}${String(i).padStart(2, "0")}`,
          status: "available",
          physical: {
            wallId: wallRow.id,
            column: col,
            row,
            dimensions: t?.dimensions || { width: 400, height: 500, depth: 600 },
          },
          commercial: {
            typeId: t?.id || `type_${code}`,
            priceOverride: null,
            bookable: true,
            maxHours: t?.pricing?.maxHours ?? 72,
          },
          technical: {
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
          visual: {},
        });
      }
    }

    if (lockersToInsert.length > 0) {
      const { error: lkErr } = await supabase.from("lockers").insert(lockersToInsert);
      if (lkErr) throw new Error(lkErr.message);
    }
  }

  // Règle tarifaire initiale optionnelle
  if (pricingRule && (pricingRule.hourly != null || pricingRule.dailyCap != null)) {
    const { data: prRow } = await supabase
      .from("pricing_rules")
      .insert([
        {
          name: `Tarif ${siteRow.name}`,
          scope: { siteIds: [siteRow.id], typeCodes: "all" },
          hourly: Number(pricingRule.hourly ?? 3),
          daily_cap: Number(pricingRule.dailyCap ?? 15),
          min_minutes: 60,
          max_hours: 72,
          free_minutes: 15,
          active: true,
        },
      ])
      .select()
      .single();

    if (prRow) {
      await supabase
        .from("sites")
        .update({ pricing_rule_ids: [prRow.id] })
        .eq("id", siteRow.id);
      siteRow.pricing_rule_ids = [prRow.id];
    }
  }

  // Équipements initiaux optionnels
  if (Array.isArray(equipmentNames) && equipmentNames.length > 0) {
    const eqRows = equipmentNames.map((eqName) => ({
      site_id: siteRow.id,
      name: String(eqName),
      category: String(eqName).toLowerCase().includes("qr")
        ? "qr_reader"
        : String(eqName).toLowerCase().includes("capteur")
          ? "sensor"
          : "controller",
      status: "ok",
    }));
    await supabase.from("equipment").insert(eqRows);
  }

  await logActivityEvent({
    actor: adminUser.email,
    actorRole: adminUser.role,
    action: "Création de site",
    siteId: siteRow.id,
    result: "success",
    details: `${siteRow.name} (${totalRequested} casiers)`,
  });

  emitAdminEvent("dataset.invalidate", { reason: "site_created", siteId: siteRow.id });
  return mapSite(siteRow);
}

async function updateSiteById(id, patch, adminUser) {
  const dbPatch = {};
  if (patch.name !== undefined) dbPatch.name = patch.name;
  if (patch.city !== undefined) dbPatch.city = patch.city;
  if (patch.address !== undefined) dbPatch.address = patch.address;
  if (patch.status !== undefined) dbPatch.status = patch.status;
  if (patch.lat !== undefined) dbPatch.lat = patch.lat;
  if (patch.lng !== undefined) dbPatch.lng = patch.lng;
  if (patch.timezone !== undefined) dbPatch.timezone = patch.timezone;
  if (patch.currency !== undefined) dbPatch.currency = patch.currency;
  if (patch.vatRate !== undefined) dbPatch.vat_rate = patch.vatRate;
  if (patch.openingHours !== undefined) dbPatch.opening_hours = patch.openingHours;
  if (patch.lockerTypeIds !== undefined) dbPatch.locker_type_ids = patch.lockerTypeIds;
  if (patch.pricingRuleIds !== undefined) dbPatch.pricing_rule_ids = patch.pricingRuleIds;
  dbPatch.last_activity_at = new Date().toISOString();

  const { data, error } = await supabase
    .from("sites")
    .update(dbPatch)
    .eq("id", id)
    .select()
    .single();

  if (error) throw new Error(error.message);

  await logActivityEvent({
    actor: adminUser.email,
    actorRole: adminUser.role,
    action: "Mise à jour de site",
    siteId: id,
    result: "success",
    details: patch.status ? `Statut -> ${patch.status}` : data.name,
  });

  emitAdminEvent("dataset.invalidate", { reason: "site_updated", siteId: id });
  return mapSite(data);
}

async function duplicateSiteById(id, newName, adminUser) {
  const { data: source, error: srcErr } = await supabase
    .from("sites")
    .select("*")
    .eq("id", id)
    .single();
  if (srcErr || !source) throw new Error("Site source introuvable.");

  const { data: clone, error: cloneErr } = await supabase
    .from("sites")
    .insert([
      {
        name: newName || `${source.name} (copie)`,
        city: source.city,
        address: source.address,
        status: "online",
        lat: source.lat,
        lng: source.lng,
        timezone: source.timezone,
        currency: source.currency,
        vat_rate: source.vat_rate,
        opening_hours: source.opening_hours,
        locker_type_ids: source.locker_type_ids,
        pricing_rule_ids: source.pricing_rule_ids,
      },
    ])
    .select()
    .single();

  if (cloneErr) throw new Error(cloneErr.message);

  const { data: sourceWalls } = await supabase.from("walls").select("*").eq("site_id", id);
  const wallIdMap = new Map();
  for (const w of sourceWalls || []) {
    const { data: newWall } = await supabase
      .from("walls")
      .insert([
        {
          site_id: clone.id,
          name: w.name,
          columns: w.columns,
          rows: w.rows,
          depth: w.depth,
        },
      ])
      .select()
      .single();
    if (newWall) wallIdMap.set(w.id, newWall.id);
  }

  const { data: sourceLockers } = await supabase.from("lockers").select("*").eq("site_id", id);
  if (sourceLockers && sourceLockers.length > 0) {
    const clonedLockers = sourceLockers.map((l) => {
      const nextWallId = l.wall_id ? wallIdMap.get(l.wall_id) || null : null;
      return {
        site_id: clone.id,
        wall_id: nextWallId,
        number: l.number,
        status: "available",
        physical: { ...(l.physical || {}), wallId: nextWallId || "" },
        commercial: l.commercial,
        technical: l.technical,
        visual: l.visual || {},
        current_booking_id: null,
      };
    });
    await supabase.from("lockers").insert(clonedLockers);
  }

  await logActivityEvent({
    actor: adminUser.email,
    actorRole: adminUser.role,
    action: "Duplication de site",
    siteId: clone.id,
    result: "success",
    details: `${source.name} -> ${clone.name}`,
  });

  emitAdminEvent("dataset.invalidate", { reason: "site_duplicated", siteId: clone.id });
  return mapSite(clone);
}

const BLOCKING_BOOKING_STATUSES = [
  "pending_payment",
  "pending",
  "confirmed",
  "authorized",
  "active",
  "unclaimed",
];

function createConflictError(message) {
  const err = new Error(message);
  err.code = "LOCKER_HAS_ACTIVE_BOOKING";
  err.statusCode = 409;
  return err;
}

async function getBlockingBookingsByLockerIds(lockerIds) {
  if (!Array.isArray(lockerIds) || lockerIds.length === 0) {
    return new Map();
  }

  const { data, error } = await supabase
    .from("bookings")
    .select("id, locker_id, status, hold_expires_at")
    .in("locker_id", lockerIds)
    .in("status", BLOCKING_BOOKING_STATUSES);

  if (error) {
    throw new Error(`Unable to verify locker bookings: ${error.message}`);
  }

  const now = Date.now();
  const map = new Map();
  for (const row of data || []) {
    if (!row.locker_id) continue;
    if (
      (row.status === "pending_payment" || row.status === "pending") &&
      row.hold_expires_at &&
      new Date(row.hold_expires_at).getTime() < now
    ) {
      continue;
    }
    if (!map.has(row.locker_id)) {
      map.set(row.locker_id, []);
    }
    map.get(row.locker_id).push(row);
  }
  return map;
}

async function saveSiteLayout(siteId, cells, adminUser) {
  let { data: walls } = await supabase
    .from("walls")
    .select("*")
    .eq("site_id", siteId)
    .limit(1);

  let wall = walls && walls[0];
  if (!wall) {
    const maxCol = Math.max(8, ...cells.map((c) => Number(c.col || 1)));
    const maxRow = Math.max(4, ...cells.map((c) => Number(c.row || 1)));
    const { data: createdWall, error: wErr } = await supabase
      .from("walls")
      .insert([{ site_id: siteId, name: "Mur principal", columns: maxCol, rows: maxRow, depth: 800 }])
      .select()
      .single();
    if (wErr) throw new Error(wErr.message);
    wall = createdWall;
  }

  const { data: typesData } = await supabase.from("locker_types").select("*");
  const typesByCode = new Map((typesData || []).map((t) => [t.code, t]));

  const { data: existingLockers } = await supabase
    .from("lockers")
    .select("*")
    .eq("site_id", siteId);

  const activeCells = (cells || []).filter((c) => Boolean(c.typeCode));
  const keptIds = new Set(activeCells.filter((c) => c.lockerId).map((c) => c.lockerId));
  const allExistingIds = (existingLockers || []).map((l) => l.id);
  const blockingByLockerId = await getBlockingBookingsByLockerIds(allExistingIds);

  // Interdire la suppression de tout casier ayant une réservation active, confirmée ou en blocage valide
  const removedLockers = (existingLockers || []).filter((l) => !keptIds.has(l.id));
  const protectedRemoved = removedLockers.filter(
    (l) => Boolean(l.current_booking_id) || blockingByLockerId.has(l.id)
  );
  if (protectedRemoved.length > 0) {
    throw createConflictError(
      `Impossible de supprimer un casier réservé ou occupé (${protectedRemoved.map((l) => l.number).join(", ")}).`
    );
  }

  // Interdire un changement de taille ou de statut incompatible sur un casier réservé
  for (const cell of activeCells) {
    if (!cell.lockerId) continue;
    const existing = (existingLockers || []).find((l) => l.id === cell.lockerId);
    if (!existing) continue;
    const isProtected = Boolean(existing.current_booking_id) || blockingByLockerId.has(existing.id);
    if (!isProtected) continue;

    const t = typesByCode.get(cell.typeCode);
    const nextTypeId = t?.id || `type_${cell.typeCode}`;
    const prevTypeId = existing.commercial?.typeId;
    if (prevTypeId && nextTypeId !== prevTypeId) {
      throw createConflictError(
        `Impossible de modifier la taille du casier ${existing.number} : réservation en cours.`
      );
    }
    if (cell.status && ["maintenance", "offline", "available"].includes(cell.status) && cell.status !== existing.status) {
      throw createConflictError(
        `Impossible de changer le statut du casier ${existing.number} vers « ${cell.status} » : réservation en cours.`
      );
    }
  }

  const toDelete = removedLockers.map((l) => l.id);

  if (toDelete.length > 0) {
    await supabase.from("lockers").delete().in("id", toDelete);
  }

  for (const cell of activeCells) {
    const t = typesByCode.get(cell.typeCode);
    const number = String(cell.number || `${cell.typeCode}${cell.col}${cell.row}`);
    const physical = {
      wallId: wall.id,
      column: Number(cell.col),
      row: Number(cell.row),
      dimensions: t?.dimensions || { width: 400, height: 500, depth: 600 },
    };

    if (cell.lockerId) {
      const existing = (existingLockers || []).find((l) => l.id === cell.lockerId);
      if (existing) {
        await supabase
          .from("lockers")
          .update({
            wall_id: wall.id,
            number,
            status: cell.status || existing.status,
            physical,
            commercial: {
              ...(existing.commercial || {}),
              typeId: t?.id || existing.commercial?.typeId || `type_${cell.typeCode}`,
            },
          })
          .eq("id", existing.id);
        continue;
      }
    }

    await supabase.from("lockers").insert([
      {
        site_id: siteId,
        wall_id: wall.id,
        number,
        status: cell.status || "available",
        physical,
        commercial: {
          typeId: t?.id || `type_${cell.typeCode}`,
          priceOverride: null,
          bookable: true,
          maxHours: t?.pricing?.maxHours ?? 72,
        },
        technical: {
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
        visual: {},
      },
    ]);
  }

  const { data: updatedLockers } = await supabase
    .from("lockers")
    .select("*")
    .eq("site_id", siteId)
    .order("number", { ascending: true });

  await logActivityEvent({
    actor: adminUser.email,
    actorRole: adminUser.role,
    action: "Enregistrement éditeur du mur",
    siteId,
    result: "success",
    details: `${activeCells.length} casiers configurés`,
  });

  emitAdminEvent("dataset.invalidate", { reason: "layout_saved", siteId });
  return {
    wall: mapWall(wall),
    lockers: (updatedLockers || []).map(mapLocker),
  };
}

async function updateLockerById(id, patch, adminUser) {
  const { data: currentLocker, error: fetchErr } = await supabase
    .from("lockers")
    .select("*")
    .eq("id", id)
    .single();
  if (fetchErr || !currentLocker) {
    throw new Error(fetchErr?.message || "Casier introuvable");
  }

  const blockingByLockerId = await getBlockingBookingsByLockerIds([id]);
  const hasBlockingBooking =
    Boolean(currentLocker.current_booking_id) || blockingByLockerId.has(id);

  if (hasBlockingBooking) {
    const nextTypeId = patch.commercial?.typeId;
    const prevTypeId = currentLocker.commercial?.typeId;
    if (nextTypeId && prevTypeId && nextTypeId !== prevTypeId) {
      throw createConflictError(
        `Impossible de modifier la taille du casier ${currentLocker.number} : réservation en cours.`
      );
    }
    if (patch.commercial && patch.commercial.bookable === false) {
      throw createConflictError(
        `Impossible de désactiver le casier ${currentLocker.number} : réservation en cours.`
      );
    }
    if (
      patch.status &&
      ["available", "maintenance", "offline"].includes(patch.status) &&
      patch.status !== currentLocker.status
    ) {
      throw createConflictError(
        `Impossible de passer le casier ${currentLocker.number} en « ${patch.status} » : réservation en cours.`
      );
    }
  }

  const dbPatch = {};
  if (patch.number !== undefined) dbPatch.number = patch.number;
  if (patch.status !== undefined) dbPatch.status = patch.status;
  if (patch.physical !== undefined) dbPatch.physical = patch.physical;
  if (patch.commercial !== undefined) dbPatch.commercial = patch.commercial;
  if (patch.technical !== undefined) dbPatch.technical = patch.technical;
  if (patch.visual !== undefined) dbPatch.visual = patch.visual;

  const { data, error } = await supabase
    .from("lockers")
    .update(dbPatch)
    .eq("id", id)
    .select()
    .single();
  if (error) throw new Error(error.message);

  await logActivityEvent({
    actor: adminUser.email,
    actorRole: adminUser.role,
    action: "Modification casier",
    siteId: data.site_id,
    lockerId: id,
    result: "success",
    details: `Casier ${data.number}`,
  });

  emitAdminEvent("locker.status_changed", { lockerId: id, status: data.status });
  return mapLocker(data);
}

async function runLockerRemoteCommand(id, command, adminUser) {
  const { data: locker, error } = await supabase
    .from("lockers")
    .select("*")
    .eq("id", id)
    .single();

  const at = new Date().toISOString();
  if (error || !locker) {
    return { ok: false, message: "Casier introuvable", at };
  }

  let ok = true;
  let message = `Commande « ${command} » exécutée`;
  const dbPatch = {};

  if (command === "open" || command === "unlock") {
    const hardwareNumber = locker.technical?.hardwareId || locker.number;
    try {
      const openResult = await keyniusService.openLocker(hardwareNumber);
      if (!openResult || openResult.success === false) {
        ok = false;
        message = `Échec ouverture Keynius: ${openResult?.error || openResult?.details || "LOCKER_OPEN_FAILED"}`;
      } else {
        dbPatch.status = "open";
        dbPatch.last_opened_at = at;
      }
    } catch (err) {
      ok = false;
      message = `Échec ouverture Keynius: ${err.message}`;
    }
  } else if (command === "close" || command === "lock") {
    dbPatch.status = locker.current_booking_id ? "occupied" : "available";
    dbPatch.last_closed_at = at;
  } else if (command === "reboot_controller") {
    dbPatch.technical = { ...(locker.technical || {}), lastSeen: at };
  } else if (command === "test_lock" || command === "test_sensor" || command === "diagnostic") {
    dbPatch.technical = { ...(locker.technical || {}), lastSeen: at, connected: true };
  }

  if (ok && Object.keys(dbPatch).length > 0) {
    await supabase.from("lockers").update(dbPatch).eq("id", id);
    emitAdminEvent("locker.status_changed", {
      lockerId: id,
      status: dbPatch.status || locker.status,
    });
  }

  await logActivityEvent({
    actor: adminUser.email,
    actorRole: adminUser.role,
    action: `Commande: ${command}`,
    siteId: locker.site_id,
    lockerId: locker.id,
    result: ok ? "success" : "failure",
    details: `Casier ${locker.number} — ${message}`,
  });

  return { ok, message, at };
}

// ---------------- LOT 2 : TARIFICATION & RÉSERVATIONS ----------------

async function createPricingRule(payload, adminUser) {
  const { data, error } = await supabase
    .from("pricing_rules")
    .insert([
      {
        name: payload.name || "Nouvelle règle",
        scope: payload.scope || { siteIds: "all", typeCodes: "all" },
        hourly: Number(payload.hourly ?? 3),
        daily_cap: Number(payload.dailyCap ?? 15),
        min_minutes: Number(payload.minMinutes ?? 60),
        max_hours: Number(payload.maxHours ?? 72),
        free_minutes: Number(payload.freeMinutes ?? 15),
        promo: payload.promo || null,
        active: payload.active !== undefined ? Boolean(payload.active) : true,
      },
    ])
    .select()
    .single();
  if (error) throw new Error(error.message);

  await logActivityEvent({
    actor: adminUser.email,
    actorRole: adminUser.role,
    action: "Création règle tarifaire",
    result: "success",
    details: data.name,
  });

  emitAdminEvent("dataset.invalidate", { reason: "pricing_created" });
  return mapPricingRule(data);
}

async function updatePricingRule(id, patch, adminUser) {
  const dbPatch = {};
  if (patch.name !== undefined) dbPatch.name = patch.name;
  if (patch.scope !== undefined) dbPatch.scope = patch.scope;
  if (patch.hourly !== undefined) dbPatch.hourly = Number(patch.hourly);
  if (patch.dailyCap !== undefined) dbPatch.daily_cap = Number(patch.dailyCap);
  if (patch.minMinutes !== undefined) dbPatch.min_minutes = Number(patch.minMinutes);
  if (patch.maxHours !== undefined) dbPatch.max_hours = Number(patch.maxHours);
  if (patch.freeMinutes !== undefined) dbPatch.free_minutes = Number(patch.freeMinutes);
  if (patch.promo !== undefined) dbPatch.promo = patch.promo;
  if (patch.active !== undefined) dbPatch.active = Boolean(patch.active);

  const { data, error } = await supabase
    .from("pricing_rules")
    .update(dbPatch)
    .eq("id", id)
    .select()
    .single();
  if (error) throw new Error(error.message);

  await logActivityEvent({
    actor: adminUser.email,
    actorRole: adminUser.role,
    action: "Modification règle tarifaire",
    result: "success",
    details: data.name,
  });

  emitAdminEvent("dataset.invalidate", { reason: "pricing_updated" });
  return mapPricingRule(data);
}

async function updateBookingStatusById(id, status, adminUser) {
  const { data, error } = await supabase
    .from("bookings")
    .update({ status })
    .eq("id", id)
    .select()
    .single();
  if (error) throw new Error(error.message);

  await logActivityEvent({
    actor: adminUser.email,
    actorRole: adminUser.role,
    action: "Mise à jour réservation",
    siteId: data.site_id || null,
    lockerId: data.locker_id || null,
    result: "success",
    details: `DB-${data.id} -> ${status}`,
  });

  emitAdminEvent("dataset.invalidate", { reason: "booking_updated" });
  return mapBooking(data);
}

// ---------------- LOT 3 : SUPERVISION, MATÉRIEL, NOTIFICATIONS & CONFIG ----------------

async function createIncident(payload, adminUser) {
  const { data, error } = await supabase
    .from("incidents")
    .insert([
      {
        site_id: payload.siteId,
        locker_id: payload.lockerId || null,
        title: payload.title,
        category: payload.category || "hardware",
        severity: payload.severity || "medium",
        status: payload.status || "open",
        assignee: payload.assignee || null,
      },
    ])
    .select()
    .single();
  if (error) throw new Error(error.message);
  emitAdminEvent("dataset.invalidate", { reason: "incident_created" });
  return mapIncident(data);
}

async function updateIncident(id, patch, adminUser) {
  const dbPatch = {};
  if (patch.status !== undefined) dbPatch.status = patch.status;
  if (patch.severity !== undefined) dbPatch.severity = patch.severity;
  if (patch.assignee !== undefined) dbPatch.assignee = patch.assignee;

  const { data, error } = await supabase
    .from("incidents")
    .update(dbPatch)
    .eq("id", id)
    .select()
    .single();
  if (error) throw new Error(error.message);

  await logActivityEvent({
    actor: adminUser.email,
    actorRole: adminUser.role,
    action: "Mise à jour incident",
    siteId: data.site_id,
    result: "success",
    details: `${data.title} -> ${data.status}`,
  });

  emitAdminEvent("dataset.invalidate", { reason: "incident_updated" });
  return mapIncident(data);
}

async function createMaintenanceTask(payload, adminUser) {
  const { data, error } = await supabase
    .from("maintenance_tasks")
    .insert([
      {
        site_id: payload.siteId,
        locker_id: payload.lockerId || null,
        type: payload.type || "corrective",
        title: payload.title,
        technician: payload.technician || "",
        scheduled_at: payload.scheduledAt || new Date().toISOString(),
        status: payload.status || "planned",
        cost: Number(payload.cost ?? 0),
        parts: Array.isArray(payload.parts) ? payload.parts : [],
      },
    ])
    .select()
    .single();
  if (error) throw new Error(error.message);
  emitAdminEvent("dataset.invalidate", { reason: "maintenance_created" });
  return mapMaintenance(data);
}

async function updateMaintenanceTask(id, patch) {
  const dbPatch = {};
  if (patch.status !== undefined) dbPatch.status = patch.status;
  if (patch.technician !== undefined) dbPatch.technician = patch.technician;
  if (patch.cost !== undefined) dbPatch.cost = Number(patch.cost);
  if (patch.parts !== undefined) dbPatch.parts = patch.parts;

  const { data, error } = await supabase
    .from("maintenance_tasks")
    .update(dbPatch)
    .eq("id", id)
    .select()
    .single();
  if (error) throw new Error(error.message);
  emitAdminEvent("dataset.invalidate", { reason: "maintenance_updated" });
  return mapMaintenance(data);
}

async function runEquipmentDiagnostic(id, adminUser) {
  const { data: eq, error } = await supabase
    .from("equipment")
    .select("*")
    .eq("id", id)
    .single();
  const at = new Date().toISOString();
  if (error || !eq) {
    return { ok: false, message: "Équipement introuvable", at };
  }

  await logActivityEvent({
    actor: adminUser.email,
    actorRole: adminUser.role,
    action: "Diagnostic équipement",
    siteId: eq.site_id,
    result: "success",
    details: `${eq.name} (${eq.status})`,
  });

  emitAdminEvent("dataset.invalidate", { reason: "equipment_diagnostic" });
  return { ok: true, message: `Diagnostic lancé sur ${eq.name}`, at };
}

async function updateNotificationRule(id, patch) {
  const dbPatch = {};
  if (patch.channels !== undefined) dbPatch.channels = patch.channels;
  if (patch.enabled !== undefined) dbPatch.enabled = Boolean(patch.enabled);
  if (patch.severity !== undefined) dbPatch.severity = patch.severity;

  const { data, error } = await supabase
    .from("notification_rules")
    .update(dbPatch)
    .eq("id", id)
    .select()
    .single();
  if (error) throw new Error(error.message);
  emitAdminEvent("dataset.invalidate", { reason: "notification_updated" });
  return mapNotificationRule(data);
}

async function updatePlatformConfig(patch, adminUser) {
  const dbPatch = { updated_at: new Date().toISOString() };
  if (patch.brandName !== undefined) dbPatch.brand_name = patch.brandName;
  if (patch.currency !== undefined) dbPatch.currency = patch.currency;
  if (patch.vatRate !== undefined) dbPatch.vat_rate = Number(patch.vatRate);
  if (patch.locale !== undefined) dbPatch.locale = patch.locale;
  if (patch.supportEmail !== undefined) dbPatch.support_email = patch.supportEmail;
  if (patch.apiBaseUrl !== undefined) dbPatch.api_base_url = patch.apiBaseUrl;
  if (patch.realtimeUrl !== undefined) dbPatch.realtime_url = patch.realtimeUrl;
  if (patch.mode !== undefined) dbPatch.mode = patch.mode;

  const { data, error } = await supabase
    .from("platform_config")
    .upsert([{ id: "default", ...dbPatch }], { onConflict: "id" })
    .select()
    .single();
  if (error) throw new Error(error.message);

  await logActivityEvent({
    actor: adminUser.email,
    actorRole: adminUser.role,
    action: "Mise à jour configuration globale",
    result: "success",
  });

  emitAdminEvent("dataset.invalidate", { reason: "config_updated" });
  return mapConfig(data);
}

async function updateLockerType(id, patch) {
  const dbPatch = {};
  if (patch.name !== undefined) dbPatch.name = patch.name;
  if (patch.available !== undefined) dbPatch.available = Boolean(patch.available);
  if (patch.pricing !== undefined) dbPatch.pricing = patch.pricing;
  if (patch.features !== undefined) dbPatch.features = patch.features;

  const { data, error } = await supabase
    .from("locker_types")
    .update(dbPatch)
    .eq("id", id)
    .select()
    .single();
  if (error) throw new Error(error.message);
  emitAdminEvent("dataset.invalidate", { reason: "locker_type_updated" });
  return mapLockerType(data);
}

module.exports = {
  createSiteWithSetup,
  updateSiteById,
  duplicateSiteById,
  saveSiteLayout,
  updateLockerById,
  runLockerRemoteCommand,
  createPricingRule,
  updatePricingRule,
  updateBookingStatusById,
  createIncident,
  updateIncident,
  createMaintenanceTask,
  updateMaintenanceTask,
  runEquipmentDiagnostic,
  updateNotificationRule,
  updatePlatformConfig,
  updateLockerType,
};
