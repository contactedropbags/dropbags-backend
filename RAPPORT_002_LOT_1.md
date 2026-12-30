# RAPPORT 002 — LOT 1 : Supabase et inventaire des casiers (développement local et tests hors ligne)

**Date :** 30 décembre 2026  
**Branche Git :** `securisation/roadmap-v2-lot-0` (aucun commit ni push effectué — en attente de validation)  
**Feuille de route officielle :** [`ROADMAP_V2.md`](./ROADMAP_V2.md)  
**Référence fonctionnelle :** [`FLOW_V1.md`](./FLOW_V1.md)

---

## 1. Travail effectué

1. **Migrations SQL consolidées (1.2, 1.5, 1.6, 1.7)** — rédigées localement, **non exécutées** sur Supabase :
   - `migrations/000_init_core_tables.sql` : création idempotente de `bookings`, `stripe_webhook_events` et `access_logs` (avec `booking_id bigint references public.bookings(id)` corrigeant l'incohérence historique `uuid` vs `bigint`), index et activation RLS.
   - `migrations/006_lot1_locker_inventory_and_holds.sql` :
     - Colonnes additives sur `bookings` : `size_code`, `starts_at`, `ends_at`, `hold_expires_at`.
     - Contrainte des statuts autorisés sur `lockers` (`available`, `reserved`, `occupied`, `open`, `maintenance`, `error`, `offline`).
     - Contrainte anti-chevauchement PostgreSQL `EXCLUDE USING gist` sur `(locker_id, tstzrange(starts_at, ends_at, '[)'))`.
     - Fonctions RPC transactionnelles : `reserve_available_locker` (`FOR UPDATE OF l SKIP LOCKED`), `release_expired_booking_holds`, `release_locker_by_id`.
2. **Suppression des 3 limites codées en dur de 28 casiers (1.4)** :
   - `src/services/lockerService.js` : suppression de `TOTAL_LOCKERS = 28` et du tableau RAM ; passage à des appels Supabase (`reserve_available_locker`, `release_locker_by_id`, `release_expired_booking_holds`, `getLockersStatus`) + utilitaire `hasPeriodOverlap`.
   - `src/services/keynius/providers/mockKeyniusProvider.js` : suppression de `TOTAL_LOCKERS = 28` ; registre `Map` entièrement dynamique acceptant un nombre arbitraire de casiers et des identifiants alphanumériques (`registerLockers`, création à la demande).
   - `src/services/devResetService.js` : suppression de `TOTAL_LOCKERS = 28` ; libération dynamique des casiers liés aux réservations `dev-test-%` avant suppression.
3. **Liaison réservations ↔ sites/casiers et blocages temporaires (1.3, 1.5, 1.6, 1.7)** :
   - `src/services/bookingService.js` :
     - `saveBooking()` conserve `site_id`, `locker_id` et `locker_number`.
     - Ajout de `createBookingWithLockerHold()` : réserve atomiquement un casier pour `[startsAt, endsAt)` avec `hold_expires_at`, crée la réservation en `pending_payment`, et libère automatiquement le casier si l'insertion échoue (notamment sur conflit `23P01`).
     - Ajout de `releaseExpiredBookingHolds()`.
     - Mise à jour de `openLockerForStay()` et `closeLocker()` pour utiliser `lockerService` asynchrone et persister `site_id` / `locker_id`.
4. **Protection administrative des casiers réservés (1.8)** :
   - `src/services/adminLotService.js` : vérification des réservations actives, confirmées ou en blocage valide (`getBlockingBookingsByLockerIds`) dans `saveSiteLayout()` et `updateLockerById()`. Refus (`409` / `LOCKER_HAS_ACTIVE_BOOKING`) en cas de tentative de suppression, changement de taille, passage en `maintenance`/`offline`/`available` ou désactivation (`bookable: false`).
   - `src/routes/adminRoutes.js` : propagation du code HTTP `409` sur `PUT /sites/:id/layout`, `PATCH /lockers/:id` et `PATCH /lockers/:id/status`.
5. **Tests automatisés hors ligne** :
   - Création de `test/lot1-inventory.test.js` (9 tests couvrant 1.2 à 1.8) tout en préservant les 10 tests du LOT 0.

---

## 2. Fichiers modifiés

| Fichier | Rôle de la modification |
|---|---|
| `src/services/lockerService.js` | Remplacement du tableau RAM 28 casiers par appels RPC/Supabase + `hasPeriodOverlap` |
| `src/services/keynius/providers/mockKeyniusProvider.js` | Suppression de `TOTAL_LOCKERS = 28`, registre dynamique `Map` + `registerLockers` |
| `src/services/devResetService.js` | Suppression de `TOTAL_LOCKERS = 28`, libération dynamique des casiers liés aux bookings de test |
| `src/services/bookingService.js` | `createBookingWithLockerHold`, `releaseExpiredBookingHolds`, liaison `site_id`/`locker_id`, appels async à `lockerService` |
| `src/services/adminLotService.js` | Protection `LOCKER_HAS_ACTIVE_BOOKING` (409) dans `saveSiteLayout` et `updateLockerById` |
| `src/routes/adminRoutes.js` | Retour HTTP `err.statusCode` (409) sur les conflits de casier réservé |
| `ROADMAP_V2.md` | Mise à jour des cases cochées du LOT 1 (1.2 à 1.8 cochées sur validation hors ligne ; 1.1 laissée ouverte) |

---

## 3. Fichiers créés ou supprimés

- **Créés :**
  - `migrations/000_init_core_tables.sql`
  - `migrations/006_lot1_locker_inventory_and_holds.sql`
  - `test/lot1-inventory.test.js`
  - `RAPPORT_002_LOT_1.md`
- **Supprimés :** aucun.

---

## 4. Base Supabase

- **Aucune migration exécutée sur Supabase.**
- **Aucune requête envoyée à une base distante.**
- Migrations prêtes à être appliquées sur un **environnement de test isolé** (tâche `1.1`) après votre feu vert.

---

## 5. Tests réalisés

Commande exécutée : `npm test` + `node --check` sur tous les fichiers `src/**/*.js` et `test/**/*.js`.

| Suite | Tests | Résultat |
|---|---:|---|
| `test/lot0-security.test.js` (LOT 0) | 10 | ✅ 10/10 réussis (préservés) |
| `test/lot1-inventory.test.js` (LOT 1 : 1.2 à 1.8) | 9 | ✅ 9/9 réussis |
| `node --check` (syntaxe `src/` + `test/`) | Tous | ✅ 0 erreur |

**Total :** 19 tests exécutés, **19 réussis**, 0 échec (360 ms), 100 % hors ligne.

---

## 6. Points non terminés

- **Tâche `1.1` (non cochée) :** vérification réelle du schéma (`000` à `006`), de la contrainte `EXCLUDE USING gist` et des fonctions RPC sur une **instance Supabase de test isolée** (impossible sans accès à une base de test, conformément aux consignes hors ligne).
- **LOT 2 à LOT 6 :** non commencés.

---

## 7. Problèmes rencontrés / Blocages

- **Aucun blocage technique local.**
- **Seul point en attente :** la validation de la tâche `1.1` nécessite un environnement Supabase de test isolé (jamais la production) pour exécuter `000` à `006` et tester les RPC/contraintes PostgreSQL en conditions réelles.

---

## 8. Sécurité et données

- Aucun secret affiché ni modifié.
- Aucun accès aux services réels, aucun déploiement, aucune migration distante, aucun appel au matériel physique.
- Aucune décision commerciale en attente n'a été tranchée.

---

## 9. Compatibilité

- Tous les 10 tests du LOT 0 passent sans modification.
- Les signatures publiques existantes (`saveBooking`, `openLockerForStay`, `closeLocker`, `saveSiteLayout`, `updateLockerById`, `mockKeyniusProvider`) restent compatibles avec l'architecture existante.

---

## 10. Prochaine étape recommandée

Valider et commiter/pousser ce travail du **LOT 1** sur `securisation/roadmap-v2-lot-0`, puis au choix :
- exécuter la vérification de la tâche **1.1** sur une base Supabase de test isolée, ou
- passer au **LOT 2 (Tarification et réservation)** avec votre accord explicite.
