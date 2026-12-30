// Charger les variables d'environnement (.env)
require("dotenv").config();

// Import des dépendances
const express = require("express");
const cors =require("cors");

// Import des routes
const accessRoutes = require("./routes/accessRoutes");
const bookingRoutes = require("./routes/bookingRoutes");
const publicSiteRoutes = require("./routes/publicSiteRoutes");
const paymentRoutes = require("./routes/paymentRoutes");
const stripeWebhook = require("./routes/stripeWebhookRoutes");
const accessControlRoutes = require("./routes/accessControlRoutes");
const adminAuthRoutes = require("./routes/adminAuthRoutes");
const adminRoutes = require("./routes/adminRoutes");

// Middleware de sécurité (API key terminaux + JWT Supabase back-office)
const authMiddleware = require("./middleware/auth");
const { adminAuth } = require("./middleware/adminAuth");
const { processExpiredCheckouts } = require("./services/bookingService");
const accessControlService = require("./services/accessControl/accessControlService");
const keyniusService = require("./services/keyniusService");

const CHECKOUT_POLL_MS = 30000;

// Initialisation de l'app
const app = express();

const configuredCorsOrigins = (process.env.CORS_ORIGINS || "")
  .split(",")
  .map((origin) => origin.trim())
  .filter(Boolean);

const LOCALHOST_ORIGIN_RE = /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i;
const LOVABLE_ORIGIN_RE = /^https:\/\/[a-z0-9-]+\.(lovable\.app|lovableproject\.com)$/i;
const RENDER_ORIGIN_RE = /^https:\/\/dropbags-[a-z0-9-]+\.onrender\.com$/i;

app.use(
  cors({
    origin(origin, callback) {
      if (!origin) return callback(null, true);
      if (configuredCorsOrigins.includes(origin)) return callback(null, true);
      if (
        LOCALHOST_ORIGIN_RE.test(origin) ||
        LOVABLE_ORIGIN_RE.test(origin) ||
        RENDER_ORIGIN_RE.test(origin)
      ) {
        return callback(null, true);
      }
      return callback(new Error("Origin not allowed by CORS"));
    },
    methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    allowedHeaders: ["Content-Type", "Authorization", "x-api-key"],
    credentials: true,
  }),
);

/**
 * 🔥 IMPORTANT (Render / Production)
 * Render impose un port dynamique via process.env.PORT
 */
const PORT = process.env.PORT || 3000;

/**
 * ================================
 * 🏠 ROUTE RACINE (TEST SERVEUR)
 * ================================
 * Permet de vérifier que ton backend fonctionne
 */
app.get("/", (req, res) => {
  res.send("🚀 Dropbags backend is running !");
});

/**
 * ================================
 * 💳 WEBHOOK STRIPE
 * ================================
 * ⚠️ DOIT être AVANT express.json()
 * Stripe a besoin du body brut
 */
const stripeWebhookRawParser = express.raw({
  type: (req) => {
    const contentType = req.headers["content-type"] || "";
    return contentType.includes("application/json");
  }
});

// Route officielle Stripe Dashboard
app.use("/webhooks/stripe", stripeWebhookRawParser, stripeWebhook);
// Alias rétro-compat (ancienne config Stripe /webhook)
app.use("/webhook", stripeWebhookRawParser, stripeWebhook);

/**
 * ================================
 * 🧠 MIDDLEWARE GLOBAL
 * ================================
 */
app.use(express.json());

/**
 * ================================
 * 🌐 ROUTES PUBLIQUES
 * ================================
 * Pas besoin d'authentification
 */
app.use("/api", bookingRoutes);
app.use("/api", publicSiteRoutes);
app.use("/payment", paymentRoutes);

/**
 * ================================
 * 🚪 ACCESS CONTROL (porte / Akuvox)
 * ================================
 * Terminal physique → validation QR/PIN + ouverture relais
 */
app.use("/access", accessControlRoutes);

/**
 * ================================
 * 🔐 ROUTES PROTÉGÉES
 * ================================
 * Nécessitent une API_KEY (terminaux) ou un JWT Supabase Admin (back-office)
 */
app.use("/api/access", authMiddleware, accessRoutes);
app.use("/api/admin/auth", adminAuthRoutes);
app.use("/api/admin", adminAuth, adminRoutes);

/**
 * ================================
 * 🧪 ROUTES DEV (development only)
 * ================================
 */
if (process.env.NODE_ENV === "development") {
  const devRoutes = require("./routes/devRoutes");
  app.use("/dev", devRoutes);

  const simulatorRoutes = require("./routes/simulatorRoutes");
  app.use("/simulator", simulatorRoutes);
}

/**
 * ================================
 * 📄 ROUTE FRONT (QR CODE ACCESS)
 * ================================
 * Page HTML pour afficher QR + instructions
 */
app.get("/access", async (req, res) => {
  const { token } = req.query;

  res.send(`
    <html>
      <head>
        <title>Dropbags Access</title>
        <style>
          body {
            background: #000;
            color: #fff;
            text-align: center;
            font-family: Arial;
            padding-top: 50px;
          }
          img {
            margin-top: 20px;
          }
        </style>
      </head>
      <body>
        <h1>DROPBAGS 🔐</h1>
        <p>Scannez ce QR code pour accéder</p>
        <img src="https://api.qrserver.com/v1/create-qr-code/?size=250x250&data=${token}" />
        <p>Ou utilisez votre code PIN</p>
      </body>
    </html>
  `);
});

/**
 * ================================
 * ❌ ROUTE 404
 * ================================
 * Si aucune route ne correspond
 */
app.use((req, res) => {
  res.status(404).send("Route not found ❌");
});

/**
 * ================================
 * 🚀 LANCEMENT SERVEUR
 * ================================
 */
app.listen(PORT, () => {
  console.log(`🚀 Server running on port ${PORT}`);
  console.log("Stripe webhook endpoints: POST /webhooks/stripe | POST /webhook");
  console.log("Access control endpoints: POST /access/validate | POST /api/access/open");
  console.log("Checkout endpoints: POST /api/access/pickup | /continue | /finalize | GET /checkout-state/:bookingId");
  console.log("CHECKOUT_DECISION_TIMEOUT_MS:", process.env.CHECKOUT_DECISION_TIMEOUT_MS || 180000);
  console.log("STRIPE_WEBHOOK_SECRET loaded:", Boolean(process.env.STRIPE_WEBHOOK_SECRET));
  const accessProvider = accessControlService.getProviderName();
  const keyniusProvider = keyniusService.getProviderName();
  console.log("ACCESS_CONTROL_PROVIDER:", accessProvider);
  console.log("KEYNIUS_PROVIDER:", keyniusProvider);
  if (accessProvider === "mock") {
    console.log("Access control running in MOCK mode (no Akuvox HTTP calls)");
  }
  if (keyniusProvider === "mock") {
    console.log("Keynius running in MOCK mode (no Keynius HTTP calls)");
  }

  if (process.env.NODE_ENV === "development") {
    console.log("Dev routes enabled: POST /dev/reset | /dev/create-booking | /dev/authorize/:id | /dev/activate/:id | …");
    console.log("Access Control Simulator: http://localhost:" + PORT + "/simulator");
  }

  setInterval(async () => {
    try {
      await processExpiredCheckouts();
    } catch (error) {
      console.error("[checkout] processExpiredCheckouts failed:", error.message);
    }
  }, CHECKOUT_POLL_MS);
});