const supabase = require("../config/supabase");

const ALLOWED_ADMIN_ROLES = new Set([
  "super_admin",
  "admin",
  "operator",
  "technician",
  "viewer",
]);

function getAllowedAdminEmails() {
  const raw = process.env.ADMIN_EMAILS || "";
  return new Set(
    raw
      .split(",")
      .map((e) => e.trim().toLowerCase())
      .filter(Boolean),
  );
}

function resolveAdminRole(user) {
  if (!user) return null;
  const metaRole = user.app_metadata?.role || null;
  if (metaRole && ALLOWED_ADMIN_ROLES.has(String(metaRole))) {
    return String(metaRole);
  }
  const allowedEmails = getAllowedAdminEmails();
  if (user.email && allowedEmails.has(String(user.email).toLowerCase())) {
    return "admin";
  }
  return null;
}

/**
 * Middleware d'authentification administrateur via Supabase Auth JWT.
 * Vérifie le header `Authorization: Bearer <access_token>` auprès de Supabase
 * puis contrôle que l'utilisateur possède un rôle admin ou figure dans ADMIN_EMAILS.
 */
async function adminAuth(req, res, next) {
  try {
    const authHeader = req.headers.authorization || "";
    const match = authHeader.match(/^Bearer\s+(.+)$/i);
    if (!match) {
      return res.status(401).json({
        success: false,
        error: "ADMIN_TOKEN_MISSING",
        message: "Authentification administrateur requise.",
      });
    }

    const token = match[1].trim();
    const { data, error } = await supabase.auth.getUser(token);
    if (error || !data?.user) {
      return res.status(401).json({
        success: false,
        error: "ADMIN_TOKEN_INVALID",
        message: "Session expirée ou invalide.",
      });
    }

    const role = resolveAdminRole(data.user);
    if (!role) {
      return res.status(403).json({
        success: false,
        error: "ADMIN_FORBIDDEN",
        message: "Accès refusé : droits administrateur requis.",
      });
    }

    req.adminUser = {
      id: data.user.id,
      email: data.user.email || "",
      role,
    };

    return next();
  } catch (err) {
    console.error("[adminAuth] verification error:", err.message);
    return res.status(500).json({
      success: false,
      error: "ADMIN_AUTH_ERROR",
      message: "Erreur lors de la vérification de la session.",
    });
  }
}

function requireRole(...allowedRoles) {
  const allowedSet = new Set(allowedRoles);
  return (req, res, next) => {
    const role = req.adminUser?.role;
    if (!role || !allowedSet.has(role)) {
      return res.status(403).json({
        success: false,
        error: "ADMIN_ROLE_FORBIDDEN",
        message: "Permissions insuffisantes pour cette action.",
      });
    }
    return next();
  };
}

module.exports = {
  adminAuth,
  requireRole,
  resolveAdminRole,
  ALLOWED_ADMIN_ROLES,
};
