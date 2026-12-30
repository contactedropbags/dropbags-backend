# RAPPORT 001 — LOT 0 : Sécurisation immédiate & ROADMAP V2

**Date :** 30 décembre 2026  
**Branche Git :** `securisation/roadmap-v2-lot-0`  
**Feuille de route officielle :** [`ROADMAP_V2.md`](./ROADMAP_V2.md)  
**Référence fonctionnelle :** [`FLOW_V1.md`](./FLOW_V1.md)

---

## 1. Travail effectué

1. **Mise en place de la feuille de route officielle `ROADMAP_V2.md`** structurée autour des 7 lots (LOT 0 à LOT 6) définis dans le rapport d'audit, avec cases à cocher et rappel des décisions commerciales restant en attente (non tranchées).
2. **Archivage sans suppression des anciennes feuilles de route** dans `docs/archive/` (`README.md` et `ROADMAP_V1_AUDIT.md`).
3. **Suppression des fuites de secrets et de données d'accès dans les logs (0.1)** :
   - Suppression du `console.log` de `STRIPE_SECRET_KEY` dans `src/services/stripeService.js`.
   - Suppression des `console.log` de `API_KEY` et `x-api-key` dans `src/middleware/auth.js`.
   - Suppression des PIN, tokens QR et URLs QR des logs dans `src/services/emailService.js`, `src/services/smsService.js`, `src/services/qrService.js` et `src/services/bookingService.js`.
   - Initialisation paresseuse du client Resend dans `src/services/emailService.js` afin d'éviter tout crash au chargement hors ligne.
4. **Désactivation des routes financières dangereuses (0.2)** :
   - `POST /api/close-locker` et `POST /payment/create-test-payment` renvoient désormais `410 Gone` (`ROUTE_DISABLED`).
5. **Sécurisation des routes d'ouverture (0.3)** :
   - `bookingService.openLockerForStay()` vérifie désormais systématiquement que la réservation est en statut `authorized` ou `active` et que sa date d'expiration (`expiresAt` / `expires_at`) n'est pas dépassée avant toute attribution ou ouverture.
   - `POST /api/access/stay` renvoie `403` lorsque l'accès est refusé.
   - `adminLotService.runLockerRemoteCommand()` vérifie explicitement `openResult.success` avant de marquer un casier comme `open` et renvoie `ok: false` en cas d'échec matériel.
6. **Application des permissions administratives par rôle (0.4)** :
   - Ajout du middleware `requireRole(...allowedRoles)` dans `src/middleware/adminAuth.js`.
   - Application sur l'ensemble des routes d'écriture de `src/routes/adminRoutes.js` (`viewer` en lecture seule, `technician` sur casiers/incidents/maintenance/diagnostic, `operator` en plus sur statuts de réservation et notifications, `admin`/`super_admin` sur sites/layout/types/tarifs/config).
7. **Isolation de l'authentification Supabase du client serveur (0.5)** :
   - Ajout de `persistSession: false` sur le client serveur `service_role` et ajout de la factory `createSupabaseAuthClient()` dans `src/config/supabase.js`.
   - Utilisation de `createSupabaseAuthClient()` dans `src/routes/adminAuthRoutes.js` pour `/login` et `/refresh`.
8. **Désactivation des SMS pour la V1 (0.6)** :
   - Suppression de l'appel `sendSMS` dans `bookingService.markBookingPaidAndSendAccess()`.
   - Garde explicite `SMS_ENABLED === "true"` dans `src/services/smsService.js` (désactivé par défaut).
9. **Mocks par défaut en développement et en test (0.7)** :
   - `accessControlService.getProviderName()` et `keyniusService.getProviderName()` retournent `"mock"` par défaut lorsque `NODE_ENV` vaut `"development"` ou `"test"` et qu'aucune variable provider n'est forcée.
   - Mise à jour des logs de démarrage dans `src/server.js` pour afficher le provider réellement résolu.
10. **Suite de tests automatisés hors ligne (0.8)** :
    - Configuration de `npm test` (`NODE_ENV=test node --test test/*.test.js`) et création de `test/lot0-security.test.js` (10 tests couvrant les 8 tâches du LOT 0).

---

## 2. Fichiers modifiés

| Fichier | Rôle de la modification |
|---|---|
| `src/config/supabase.js` | Désactivation de `persistSession` sur le client serveur + factory `createSupabaseAuthClient()` |
| `src/middleware/auth.js` | Suppression des logs de `API_KEY` et `x-api-key` |
| `src/middleware/adminAuth.js` | Ajout du middleware `requireRole(...allowedRoles)` |
| `src/routes/adminAuthRoutes.js` | Utilisation de `createSupabaseAuthClient()` pour `/login` et `/refresh` |
| `src/routes/adminRoutes.js` | Application des permissions par rôle sur les routes d'écriture |
| `src/routes/bookingRoutes.js` | Désactivation de `POST /api/close-locker` (`410 ROUTE_DISABLED`) |
| `src/routes/paymentRoutes.js` | Désactivation de `POST /payment/create-test-payment` (`410 ROUTE_DISABLED`) |
| `src/routes/accessRoutes.js` | Retour HTTP 403 sur refus d'accès dans `POST /api/access/stay` |
| `src/services/stripeService.js` | Suppression du log de `STRIPE_SECRET_KEY` |
| `src/services/emailService.js` | Suppression du log de PIN + initialisation paresseuse de Resend |
| `src/services/smsService.js` | Désactivation par défaut pour la V1 + suppression des logs sensibles |
| `src/services/qrService.js` | Suppression du log de l'URL contenant le `qrToken` |
| `src/services/bookingService.js` | Suppression logs sensibles, désactivation appel SMS, contrôle statut/expiration dans `openLockerForStay` |
| `src/services/adminLotService.js` | Vérification explicite de `openResult.success` dans `runLockerRemoteCommand` |
| `src/services/accessControl/accessControlService.js` | Provider `mock` par défaut en `development` / `test` |
| `src/services/keyniusService.js` | Provider `mock` par défaut en `development` / `test` |
| `src/server.js` | Affichage des providers résolus par `getProviderName()` |
| `package.json` | Script `npm test` branché sur `NODE_ENV=test node --test test/*.test.js` |

---

## 3. Fichiers créés ou supprimés

- **Créés :**
  - `ROADMAP_V2.md` — feuille de route officielle unique (7 lots, cases à cocher).
  - `docs/archive/README.md` — index d'archive des anciennes feuilles de route.
  - `docs/archive/ROADMAP_V1_AUDIT.md` — copie d'archive de `dropbags-backend-audit/ROADMAP.md`.
  - `test/lot0-security.test.js` — suite de tests automatisés hors ligne pour le LOT 0.
  - `RAPPORT_001_LOT_0.md` — présent rapport de fin d'intervention.
- **Supprimés :** aucun.

---

## 4. Base Supabase

- **Aucune migration exécutée.**
- **Aucune requête envoyée à Supabase.**
- Aucune table, colonne, index ou contrainte modifiée dans ce lot.

---

## 5. Tests réalisés

Commande exécutée : `npm test` + `node --check` sur tous les fichiers `src/**/*.js` et `test/**/*.js`.

| Test | Résultat |
|---|---|
| `node --check` sur tous les fichiers `src/` et `test/` | ✅ Réussi (0 erreur) |
| 0.1 — `stripeService` ne logue pas `STRIPE_SECRET_KEY` | ✅ Réussi |
| 0.1 — `middleware/auth` ne logue ni `API_KEY` ni `x-api-key` | ✅ Réussi |
| 0.1 — `qrService`, `bookingService.findBookingByToken`, `emailService` ne loguent ni `qrToken` ni PIN | ✅ Réussi |
| 0.2 — `POST /api/close-locker` et `POST /payment/create-test-payment` renvoient 410 | ✅ Réussi |
| 0.3 — `openLockerForStay` refuse `pending`, `closed`, `expired` et `expiresAt` dépassé sans appel matériel | ✅ Réussi |
| 0.3 — `runLockerRemoteCommand` renvoie `ok: false` sur erreur mock Keynius et ne passe pas le casier à `open` | ✅ Réussi |
| 0.4 — `requireRole` bloque `viewer`, `technician`, `operator` sur les routes hors de leur périmètre | ✅ Réussi |
| 0.5 — `adminAuthRoutes` utilise `createSupabaseAuthClient()` sans muter le client serveur | ✅ Réussi |
| 0.6 — `smsService.sendSMS` est désactivé par défaut et ne logue ni PIN ni téléphone | ✅ Réussi |
| 0.7 — `accessControlService` et `keyniusService` utilisent `mock` par défaut en `development` et `test` | ✅ Réussi |

**Total :** 10 tests exécutés, **10 réussis**, 0 échec (287 ms), 100 % hors ligne.

---

## 6. Points non terminés

- Les lots **LOT 1 à LOT 6** de `ROADMAP_V2.md` ne sont pas commencés (conformément aux consignes).
- **Hors code (action manuelle côté infrastructure) :** si Render conserve d'anciens logs contenant `STRIPE_SECRET_KEY` ou `API_KEY`, prévoir une rotation de ces clés lors du prochain cycle de déploiement.
- Vérification réelle des rôles (`app_metadata.role` / `ADMIN_EMAILS`) de vos comptes administrateurs existants dans Supabase (non vérifiable hors ligne).

---

## 7. Problèmes rencontrés

- Aucun blocage technique rencontré pendant le LOT 0.
- Aucun test échoué.

---

## 8. Sécurité et données

- **Aucun secret affiché ni lu** depuis `.env`.
- **Aucun accès aux services réels** (Supabase, Stripe, Resend, Brevo, Akuvox, Keynius).
- **Aucun déploiement effectué.**
- **Aucune donnée existante modifiée ou supprimée.**

---

## 9. Compatibilité

- L'architecture générale Express et toutes les routes existantes (hors les deux routes dangereuses volontairement désactivées en 410) sont conservées à l'identique.
- `src/config/supabase.js` continue d'exporter le client serveur par défaut (`module.exports = supabase`), garantissant une rétrocompatibilité totale avec tous les services existants.
- En production (`NODE_ENV=production`), les providers par défaut restent `akuvox` et `api` si aucune variable n'est surchargée ; en `development` et `test`, ils basculent désormais sur `mock` par sécurité.
- **Point d'attention back-office :** un utilisateur connecté uniquement via `ADMIN_EMAILS` reçoit le rôle `admin` (accès complet conservé). Seuls des comptes explicitement typés `viewer`, `technician` ou `operator` dans `app_metadata.role` verront leurs droits d'écriture restreints selon la matrice de rôles.

---

## 10. Prochaine étape recommandée

**LOT 1 — Supabase et inventaire des casiers** (suivant `ROADMAP_V2.md`) : préparation des migrations consolidées, suppression des 3 occurrences `TOTAL_LOCKERS = 28`, et liaison transactionnelle des réservations aux tables `sites` et `lockers`.

**En attente de votre accord explicite avant de démarrer le LOT 1.**
