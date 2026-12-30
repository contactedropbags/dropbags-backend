const express = require("express");
const supabase = require("../config/supabase");
const { adminAuth, resolveAdminRole } = require("../middleware/adminAuth");

const router = express.Router();

/**
 * POST /api/admin/auth/login
 * Authentifie un administrateur via Supabase Auth (email + mot de passe)
 * et retourne un JWT Supabase si l'utilisateur dispose des droits admin.
 */
router.post("/login", async (req, res) => {
  try {
    const { email, password } = req.body || {};
    if (!email || !password) {
      return res.status(400).json({
        success: false,
        error: "MISSING_CREDENTIALS",
        message: "Email et mot de passe requis.",
      });
    }

    const authClient = supabase.createSupabaseAuthClient();
    const { data, error } = await authClient.auth.signInWithPassword({
      email: String(email).trim(),
      password: String(password),
    });

    if (error || !data?.session || !data?.user) {
      return res.status(401).json({
        success: false,
        error: "INVALID_CREDENTIALS",
        message: "Identifiants invalides.",
      });
    }

    const role = resolveAdminRole(data.user);
    if (!role) {
      return res.status(403).json({
        success: false,
        error: "ADMIN_FORBIDDEN",
        message: "Ce compte ne dispose pas des droits administrateur.",
      });
    }

    return res.json({
      success: true,
      accessToken: data.session.access_token,
      refreshToken: data.session.refresh_token,
      expiresAt: data.session.expires_at,
      user: {
        id: data.user.id,
        email: data.user.email || "",
        role,
      },
    });
  } catch (err) {
    console.error("[adminAuthRoutes] login error:", err.message);
    return res.status(500).json({
      success: false,
      error: "LOGIN_FAILED",
      message: "Erreur interne lors de la connexion.",
    });
  }
});

/**
 * POST /api/admin/auth/refresh
 * Rafraîchit la session Supabase Auth à partir du refreshToken.
 */
router.post("/refresh", async (req, res) => {
  try {
    const { refreshToken } = req.body || {};
    if (!refreshToken) {
      return res.status(400).json({
        success: false,
        error: "MISSING_REFRESH_TOKEN",
        message: "Refresh token requis.",
      });
    }

    const authClient = supabase.createSupabaseAuthClient();
    const { data, error } = await authClient.auth.refreshSession({
      refresh_token: String(refreshToken),
    });

    if (error || !data?.session || !data?.user) {
      return res.status(401).json({
        success: false,
        error: "REFRESH_FAILED",
        message: "Session expirée, veuillez vous reconnecter.",
      });
    }

    const role = resolveAdminRole(data.user);
    if (!role) {
      return res.status(403).json({
        success: false,
        error: "ADMIN_FORBIDDEN",
        message: "Droits administrateur révoqués.",
      });
    }

    return res.json({
      success: true,
      accessToken: data.session.access_token,
      refreshToken: data.session.refresh_token,
      expiresAt: data.session.expires_at,
      user: {
        id: data.user.id,
        email: data.user.email || "",
        role,
      },
    });
  } catch (err) {
    console.error("[adminAuthRoutes] refresh error:", err.message);
    return res.status(500).json({
      success: false,
      error: "REFRESH_ERROR",
      message: "Erreur interne lors du rafraîchissement de session.",
    });
  }
});

/**
 * POST /api/admin/auth/update-password
 * Définit un nouveau mot de passe pour l'administrateur authentifié
 * (utilisé après redirection depuis le lien de réinitialisation Supabase).
 */
router.post("/update-password", adminAuth, async (req, res) => {
  try {
    const { password } = req.body || {};
    if (!password || String(password).length < 8) {
      return res.status(400).json({
        success: false,
        error: "WEAK_PASSWORD",
        message: "Le mot de passe doit contenir au moins 8 caractères.",
      });
    }

    const { error } = await supabase.auth.admin.updateUserById(req.adminUser.id, {
      password: String(password),
    });

    if (error) {
      return res.status(400).json({
        success: false,
        error: "UPDATE_PASSWORD_FAILED",
        message: error.message,
      });
    }

    return res.json({ success: true });
  } catch (err) {
    console.error("[adminAuthRoutes] update-password error:", err.message);
    return res.status(500).json({
      success: false,
      error: "UPDATE_PASSWORD_ERROR",
      message: "Erreur interne lors de la mise à jour du mot de passe.",
    });
  }
});

module.exports = router;
