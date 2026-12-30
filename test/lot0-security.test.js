const test = require("node:test");
const assert = require("node:assert/strict");
const { PassThrough } = require("node:stream");

// Environnement de test strictement hors ligne avec clés factices
process.env.NODE_ENV = "test";
process.env.SUPABASE_URL = "http://127.0.0.1:1";
process.env.SUPABASE_SERVICE_KEY = "dummy_service_key_for_offline_tests";
process.env.SUPABASE_ANON_KEY = "dummy_anon_key_for_offline_tests";
process.env.STRIPE_SECRET_KEY = "sk_test_dummy_secret_key_never_logged";
process.env.STRIPE_WEBHOOK_SECRET = "whsec_dummy_webhook_secret";
process.env.API_KEY = "dummy_terminal_api_key_never_logged";
process.env.RESEND_API_KEY = "re_dummy_resend_key";
delete process.env.ACCESS_CONTROL_PROVIDER;
delete process.env.KEYNIUS_PROVIDER;
delete process.env.SMS_ENABLED;

const express = require("express");

function invokeExpress(app, { method, url, headers = {}, body = null }) {
  return new Promise((resolve, reject) => {
    const req = new PassThrough();
    req.method = method;
    req.url = url;
    req.headers = { ...headers };
    if (body !== null) {
      const payload = typeof body === "string" ? body : JSON.stringify(body);
      req.headers["content-type"] = req.headers["content-type"] || "application/json";
      req.headers["content-length"] = String(Buffer.byteLength(payload));
      req.write(payload);
    }
    req.end();

    let statusCode = 200;
    let settled = false;
    const finish = (responseBody) => {
      if (settled) return;
      settled = true;
      resolve({ status: statusCode, body: responseBody });
    };

    const res = {
      statusCode: 200,
      headersSent: false,
      status(code) {
        statusCode = code;
        this.statusCode = code;
        return this;
      },
      json(data) {
        this.headersSent = true;
        finish(data);
        return this;
      },
      send(data) {
        this.headersSent = true;
        finish(data);
        return this;
      },
      end(data) {
        this.headersSent = true;
        finish(data || "");
        return this;
      },
      set() { return this; },
      setHeader() {},
      getHeader() {},
      get() {},
      header() { return this; },
      type() { return this; },
    };

    app.handle(req, res, (err) => {
      if (err) return reject(err);
      finish({ notFound: true });
    });
  });
}

function captureConsole(fn) {
  const logs = [];
  const origLog = console.log;
  const origWarn = console.warn;
  const origError = console.error;
  const record = (...args) => logs.push(args.map((a) => (typeof a === "string" ? a : JSON.stringify(a))).join(" "));
  console.log = record;
  console.warn = record;
  console.error = record;
  const restore = () => {
    console.log = origLog;
    console.warn = origWarn;
    console.error = origError;
  };
  try {
    const result = fn();
    if (result && typeof result.then === "function") {
      return result.finally(restore).then((val) => ({ val, logs }));
    }
    restore();
    return { val: result, logs };
  } catch (err) {
    restore();
    throw err;
  }
}

// ---------------------------------------------------------------------------
// 0.1 — Aucun secret ni donnée d'accès (PIN, QR token) dans les logs
// ---------------------------------------------------------------------------
test("0.1 - stripeService ne logue pas STRIPE_SECRET_KEY au chargement", () => {
  const resolved = require.resolve("../src/services/stripeService");
  delete require.cache[resolved];
  const { logs } = captureConsole(() => require("../src/services/stripeService"));
  const joined = logs.join("\n");
  assert.equal(joined.includes(process.env.STRIPE_SECRET_KEY), false);
});

test("0.1 - middleware/auth ne logue ni API_KEY ni le header x-api-key", async () => {
  const authMiddleware = require("../src/middleware/auth");
  const app = express();
  app.use("/protected", authMiddleware, (req, res) => res.json({ ok: true }));

  const { val: deniedRes, logs: deniedLogs } = await captureConsole(() =>
    invokeExpress(app, {
      method: "GET",
      url: "/protected",
      headers: { "x-api-key": "wrong_header_secret_123" },
    })
  );
  assert.equal(deniedRes.status, 403);
  assert.equal(deniedLogs.join("\n").includes(process.env.API_KEY), false);
  assert.equal(deniedLogs.join("\n").includes("wrong_header_secret_123"), false);

  const { val: okRes, logs: okLogs } = await captureConsole(() =>
    invokeExpress(app, {
      method: "GET",
      url: "/protected",
      headers: { "x-api-key": process.env.API_KEY },
    })
  );
  assert.equal(okRes.status, 200);
  assert.equal(okLogs.join("\n").includes(process.env.API_KEY), false);
});

test("0.1 - qrService et bookingService.findBookingByToken ne loguent pas le qrToken", async () => {
  const qrService = require("../src/services/qrService");
  const supabase = require("../src/config/supabase");
  const bookingService = require("../src/services/bookingService");

  const secretToken = "secret_qr_token_abcdef123456";
  const { logs: qrLogs } = await captureConsole(() => qrService.generateQRCode(secretToken));
  assert.equal(qrLogs.join("\n").includes(secretToken), false);

  const origFrom = supabase.from;
  supabase.from = () => ({
    select: () => ({
      eq: () => ({
        maybeSingle: async () => ({
          data: { id: 42, status: "authorized", pin: "9988", qrToken: secretToken },
          error: null,
        }),
      }),
    }),
  });
  try {
    const { logs: bookingLogs } = await captureConsole(() =>
      bookingService.findBookingByToken(secretToken)
    );
    const joined = bookingLogs.join("\n");
    assert.equal(joined.includes(secretToken), false);
    assert.equal(joined.includes("9988"), false);
  } finally {
    supabase.from = origFrom;
  }

  // emailService ne logue pas le PIN (erreur attendue si qrUrl manquant, sans appel réseau)
  const emailService = require("../src/services/emailService");
  const { logs: emailLogs } = await captureConsole(async () => {
    try {
      await emailService.sendEmail({ to: "client@dropbags.test", pin: "7744", qrUrl: "" });
    } catch {
      // erreur attendue sur qrUrl vide
    }
  });
  assert.equal(emailLogs.join("\n").includes("7744"), false);
});

// ---------------------------------------------------------------------------
// 0.2 — Désactivation des routes financières dangereuses
// ---------------------------------------------------------------------------
test("0.2 - POST /api/close-locker et POST /payment/create-test-payment sont désactivées (410)", async () => {
  const bookingRoutes = require("../src/routes/bookingRoutes");
  const paymentRoutes = require("../src/routes/paymentRoutes");

  const app = express();
  app.use(express.json());
  app.use("/api", bookingRoutes);
  app.use("/payment", paymentRoutes);

  const closeRes = await invokeExpress(app, {
    method: "POST",
    url: "/api/close-locker",
    body: { booking: { id: 1 } },
  });
  assert.equal(closeRes.status, 410);
  assert.equal(closeRes.body.error, "ROUTE_DISABLED");

  const testPayRes = await invokeExpress(app, {
    method: "POST",
    url: "/payment/create-test-payment",
    body: {},
  });
  assert.equal(testPayRes.status, 410);
  assert.equal(testPayRes.body.error, "ROUTE_DISABLED");
});

// ---------------------------------------------------------------------------
// 0.3 — Sécurisation des routes d'ouverture
// ---------------------------------------------------------------------------
test("0.3 - openLockerForStay refuse un booking pending, closed ou expiré sans ouvrir le casier", async () => {
  const supabase = require("../src/config/supabase");
  const bookingService = require("../src/services/bookingService");
  const keyniusService = require("../src/services/keyniusService");

  const origFrom = supabase.from;
  const origOpen = keyniusService.openLocker;
  let hardwareCalled = false;
  keyniusService.openLocker = async () => {
    hardwareCalled = true;
    return { success: true };
  };

  const cases = [
    { booking: { id: 1, status: "pending" }, expectedReason: "BOOKING_NOT_PAID" },
    { booking: { id: 2, status: "closed" }, expectedReason: "BOOKING_CLOSED" },
    { booking: { id: 3, status: "expired" }, expectedReason: "BOOKING_EXPIRED" },
    {
      booking: { id: 4, status: "authorized", expiresAt: "2020-01-01T00:00:00.000Z" },
      expectedReason: "BOOKING_EXPIRED",
    },
  ];

  try {
    for (const c of cases) {
      supabase.from = () => ({
        select: () => ({
          eq: () => ({
            single: async () => ({ data: c.booking, error: null }),
          }),
        }),
      });
      const res = await bookingService.openLockerForStay(c.booking.id);
      assert.equal(res.access, "denied");
      assert.equal(res.reason, c.expectedReason);
      assert.equal(hardwareCalled, false);
    }
  } finally {
    supabase.from = origFrom;
    keyniusService.openLocker = origOpen;
  }
});

test("0.3 - runLockerRemoteCommand retourne ok:false si keyniusService renvoie { success: false }", async () => {
  const supabase = require("../src/config/supabase");
  const keyniusService = require("../src/services/keyniusService");
  const adminLotService = require("../src/services/adminLotService");

  const mockKeynius = keyniusService.getMockProvider();
  assert.ok(mockKeynius, "Le mock Keynius doit être actif en mode test");

  const origFrom = supabase.from;
  let lockerUpdatedToOpen = false;

  supabase.from = (table) => {
    if (table === "lockers") {
      return {
        select: () => ({
          eq: () => ({
            single: async () => ({
              data: {
                id: "lk-1",
                site_id: "site-1",
                number: "1",
                status: "available",
                technical: { hardwareId: "1" },
              },
              error: null,
            }),
          }),
        }),
        update: (patch) => {
          if (patch.status === "open") lockerUpdatedToOpen = true;
          return { eq: async () => ({ error: null }) };
        },
      };
    }
    return { insert: async () => ({ error: null }) };
  };

  try {
    mockKeynius.setFailureMode("error");
    const failRes = await adminLotService.runLockerRemoteCommand("lk-1", "open", {
      email: "admin@dropbags.test",
      role: "admin",
    });
    assert.equal(failRes.ok, false);
    assert.equal(lockerUpdatedToOpen, false);

    mockKeynius.setFailureMode(null);
    const okRes = await adminLotService.runLockerRemoteCommand("lk-1", "open", {
      email: "admin@dropbags.test",
      role: "admin",
    });
    assert.equal(okRes.ok, true);
    assert.equal(lockerUpdatedToOpen, true);
  } finally {
    mockKeynius.resetAll();
    supabase.from = origFrom;
  }
});

// ---------------------------------------------------------------------------
// 0.4 — Permissions administratives par rôle
// ---------------------------------------------------------------------------
test("0.4 - requireRole applique correctement les permissions sur les routes /api/admin", async () => {
  const adminRoutes = require("../src/routes/adminRoutes");

  function makeAppWithRole(role) {
    const app = express();
    app.use(express.json());
    app.use("/api/admin", (req, res, next) => {
      req.adminUser = { id: "u-1", email: `${role}@dropbags.test`, role };
      next();
    }, adminRoutes);
    return app;
  }

  // viewer : GET /me OK, écritures refusées 403
  const viewerApp = makeAppWithRole("viewer");
  assert.equal((await invokeExpress(viewerApp, { method: "GET", url: "/api/admin/me" })).status, 200);
  const vSite = await invokeExpress(viewerApp, { method: "POST", url: "/api/admin/sites", body: {} });
  assert.equal(vSite.status, 403);
  assert.equal(vSite.body.error, "ADMIN_ROLE_FORBIDDEN");
  const vCmd = await invokeExpress(viewerApp, { method: "POST", url: "/api/admin/lockers/1/command", body: {} });
  assert.equal(vCmd.status, 403);
  const vBook = await invokeExpress(viewerApp, { method: "PATCH", url: "/api/admin/bookings/1/status", body: {} });
  assert.equal(vBook.status, 403);

  // technician : refusé sur sites et bookings, mais pas bloqué par 403 sur incidents/lockers
  const techApp = makeAppWithRole("technician");
  assert.equal((await invokeExpress(techApp, { method: "POST", url: "/api/admin/sites", body: {} })).status, 403);
  assert.equal((await invokeExpress(techApp, { method: "PATCH", url: "/api/admin/bookings/1/status", body: {} })).status, 403);

  // operator : refusé sur sites et config
  const opApp = makeAppWithRole("operator");
  assert.equal((await invokeExpress(opApp, { method: "POST", url: "/api/admin/sites", body: {} })).status, 403);
  assert.equal((await invokeExpress(opApp, { method: "PATCH", url: "/api/admin/config", body: {} })).status, 403);
});

// ---------------------------------------------------------------------------
// 0.5 — Isolation du client d'authentification Supabase
// ---------------------------------------------------------------------------
test("0.5 - adminAuthRoutes utilise createSupabaseAuthClient sans muter le client serveur", async () => {
  const supabase = require("../src/config/supabase");
  const adminAuthRoutes = require("../src/routes/adminAuthRoutes");

  assert.equal(typeof supabase.createSupabaseAuthClient, "function");
  const isolated = supabase.createSupabaseAuthClient();
  assert.notEqual(isolated, supabase);

  const origFactory = supabase.createSupabaseAuthClient;
  const origServerSignIn = supabase.auth.signInWithPassword;
  let serverClientMutated = false;
  let isolatedClientUsed = false;

  supabase.auth.signInWithPassword = async () => {
    serverClientMutated = true;
    return { data: null, error: new Error("should not be called on server client") };
  };
  supabase.createSupabaseAuthClient = () => ({
    auth: {
      signInWithPassword: async () => {
        isolatedClientUsed = true;
        return {
          data: {
            session: { access_token: "tok", refresh_token: "ref", expires_at: 9999999999 },
            user: { id: "u-admin", email: "admin@dropbags.test", app_metadata: { role: "admin" } },
          },
          error: null,
        };
      },
    },
  });

  try {
    const app = express();
    app.use(express.json());
    app.use("/api/admin/auth", adminAuthRoutes);

    const res = await invokeExpress(app, {
      method: "POST",
      url: "/api/admin/auth/login",
      body: { email: "admin@dropbags.test", password: "password123" },
    });
    assert.equal(res.status, 200);
    assert.equal(res.body.success, true);
    assert.equal(isolatedClientUsed, true);
    assert.equal(serverClientMutated, false);
  } finally {
    supabase.createSupabaseAuthClient = origFactory;
    supabase.auth.signInWithPassword = origServerSignIn;
  }
});

// ---------------------------------------------------------------------------
// 0.6 — Désactivation des SMS pour la V1
// ---------------------------------------------------------------------------
test("0.6 - smsService.sendSMS est désactivé par défaut et ne logue ni PIN ni téléphone", async () => {
  const smsService = require("../src/services/smsService");
  const { val, logs } = await captureConsole(() =>
    smsService.sendSMS({
      phone: "+33612345678",
      pin: "4321",
      qrUrl: "https://example.test/secret_token_999.png",
    })
  );
  assert.deepEqual(val, { skipped: true, reason: "sms_disabled_v1" });
  const joined = logs.join("\n");
  assert.equal(joined.includes("4321"), false);
  assert.equal(joined.includes("33612345678"), false);
  assert.equal(joined.includes("secret_token_999"), false);
});

// ---------------------------------------------------------------------------
// 0.7 — Mocks par défaut en développement et en test
// ---------------------------------------------------------------------------
test("0.7 - accessControlService et keyniusService utilisent mock par défaut en dev/test", () => {
  const accessControlService = require("../src/services/accessControl/accessControlService");
  const keyniusService = require("../src/services/keyniusService");

  const origNodeEnv = process.env.NODE_ENV;
  const origAc = process.env.ACCESS_CONTROL_PROVIDER;
  const origKy = process.env.KEYNIUS_PROVIDER;

  try {
    delete process.env.ACCESS_CONTROL_PROVIDER;
    delete process.env.KEYNIUS_PROVIDER;

    process.env.NODE_ENV = "test";
    assert.equal(accessControlService.getProviderName(), "mock");
    assert.equal(keyniusService.getProviderName(), "mock");

    process.env.NODE_ENV = "development";
    assert.equal(accessControlService.getProviderName(), "mock");
    assert.equal(keyniusService.getProviderName(), "mock");

    process.env.NODE_ENV = "production";
    assert.equal(accessControlService.getProviderName(), "akuvox");
    assert.equal(keyniusService.getProviderName(), "api");
  } finally {
    process.env.NODE_ENV = origNodeEnv;
    if (origAc !== undefined) process.env.ACCESS_CONTROL_PROVIDER = origAc;
    if (origKy !== undefined) process.env.KEYNIUS_PROVIDER = origKy;
  }
});
