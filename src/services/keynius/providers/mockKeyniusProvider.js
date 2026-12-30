let failureMode = null;

// Registre dynamique des casiers simulés (aucune limite codée en dur)
const lockers = new Map();

function nowIso() {
  return new Date().toISOString();
}

function normalizeKey(lockerIdOrNumber) {
  if (lockerIdOrNumber === null || lockerIdOrNumber === undefined) {
    return null;
  }
  const key = String(lockerIdOrNumber).trim();
  if (!key || key === "NaN" || key === "undefined" || key === "null") {
    return null;
  }
  return key;
}

function ensureLocker(lockerIdOrNumber) {
  const key = normalizeKey(lockerIdOrNumber);
  if (!key) return null;

  if (!lockers.has(key)) {
    lockers.set(key, {
      number: key,
      status: "AVAILABLE",
      lastAction: null,
      updatedAt: null,
    });
  }
  return lockers.get(key);
}

function registerLockers(lockerList = []) {
  for (const item of lockerList) {
    const key = normalizeKey(typeof item === "object" ? item.number ?? item.id : item);
    if (!key) continue;
    if (!lockers.has(key)) {
      lockers.set(key, {
        number: key,
        status: (typeof item === "object" && item.status ? String(item.status).toUpperCase() : "AVAILABLE"),
        lastAction: "REGISTER",
        updatedAt: nowIso(),
      });
    }
  }
  return getAllLockerStatuses();
}

function setFailureMode(mode) {
  failureMode = mode || null;
}

function getFailureMode() {
  return failureMode;
}

function getLockerStatus(lockerNumber) {
  const key = normalizeKey(lockerNumber);
  if (!key || !lockers.has(key)) {
    return { number: lockerNumber, status: "UNKNOWN" };
  }
  return { ...lockers.get(key) };
}

function getAllLockerStatuses() {
  return Array.from(lockers.values()).map((l) => ({ ...l }));
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function openLocker(lockerNumber) {
  const locker = ensureLocker(lockerNumber);

  if (!locker) {
    return { success: false, status: "UNKNOWN", error: "LOCKER_NOT_FOUND" };
  }

  if (failureMode === "timeout") {
    await delay(8000);
    locker.status = "UNKNOWN";
    locker.lastAction = "TIMEOUT";
    locker.updatedAt = nowIso();
    return { success: false, status: "TIMEOUT", error: "MOCK_KEYNIUS_TIMEOUT" };
  }

  if (failureMode === "error") {
    locker.status = "ERROR";
    locker.lastAction = "ERROR";
    locker.updatedAt = nowIso();
    return { success: false, status: "FAILED", error: "MOCK_KEYNIUS_ERROR" };
  }

  locker.status = "OPEN";
  locker.lastAction = "OPEN";
  locker.updatedAt = nowIso();

  console.log("[Keynius][MOCK] Locker opened", { lockerNumber: locker.number });

  return {
    success: true,
    status: "SUCCESS",
    data: { lockerNumber: locker.number, mock: true },
  };
}

async function closeLocker(lockerNumber) {
  const locker = ensureLocker(lockerNumber);

  if (!locker) {
    return { success: false, status: "UNKNOWN", error: "LOCKER_NOT_FOUND" };
  }

  locker.status = "CLOSED";
  locker.lastAction = "CLOSE";
  locker.updatedAt = nowIso();

  console.log("[Keynius][MOCK] Locker closed", { lockerNumber: locker.number });

  return { success: true, status: "SUCCESS", data: { lockerNumber: locker.number, mock: true } };
}

function simulateDeposit(lockerNumber) {
  const locker = ensureLocker(lockerNumber);

  if (!locker) {
    return { success: false, status: "UNKNOWN" };
  }

  locker.status = "OCCUPIED";
  locker.lastAction = "DEPOSIT";
  locker.updatedAt = nowIso();

  console.log("[Keynius][MOCK] Bag deposited", { lockerNumber: locker.number });

  return { success: true, status: "SUCCESS", locker: { ...locker } };
}

function releaseLocker(lockerNumber) {
  const locker = ensureLocker(lockerNumber);

  if (!locker) {
    return { success: false, status: "UNKNOWN" };
  }

  locker.status = "AVAILABLE";
  locker.lastAction = "RELEASE";
  locker.updatedAt = nowIso();

  return { success: true, status: "SUCCESS", locker: { ...locker } };
}

function resetAll() {
  failureMode = null;
  lockers.clear();
}

module.exports = {
  openLocker,
  closeLocker,
  simulateDeposit,
  releaseLocker,
  registerLockers,
  getLockerStatus,
  getAllLockerStatuses,
  setFailureMode,
  getFailureMode,
  resetAll,
};
