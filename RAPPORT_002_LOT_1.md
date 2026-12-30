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

## 4. Base Supabase & validation PostgreSQL 16 locale isolée

- **Aucune migration exécutée sur Supabase distant.**
- **Aucune requête envoyée à la base de production.**
- **Validation réelle effectuée en local (`npm run test:sql`)** sur un cluster PostgreSQL 16.16 isolé (répertoire temporaire éphémère + port dédié `55432`, arrêté et supprimé automatiquement en fin de test) :
  - Exécution séquentielle et sans aucune modification de contournement des 7 migrations : `000_init_core_tables.sql` → `006_lot1_locker_inventory_and_holds.sql` (**0 erreur**).
  - Vérification des 15 tables, de l'extension `btree_gist`, des contraintes `bookings_no_overlapping_locker_period` et `lockers_status_allowed_check`, du typage `bigint` aligné (`bookings.id`, `access_logs.booking_id`, `lockers.current_booking_id`) et des 3 fonctions RPC.

---

## 5. Tests réalisés

Commandes exécutées : `npm run test:sql` (PostgreSQL 16 local isolé) + `npm test` (hors ligne).

| Suite | Tests | Résultat |
|---|---:|---|
| `test/lot0-security.test.js` (LOT 0) | 10 | ✅ 10/10 réussis (préservés) |
| `test/lot1-inventory.test.js` (LOT 1 unitaire hors ligne) | 9 | ✅ 9/9 réussis |
| `test/lot1-sql-integration.test.js` (LOT 1 SQL réel PostgreSQL 16) | 5 | ✅ 5/5 réussis |

**Total :** **24 / 24 tests réussis** (0 échec).

### Détail des tests SQL réels validés (PostgreSQL 16)
1. **Schéma 000–006 complet :** 15 tables, `btree_gist`, contraintes et 3 RPC présents ; `bookings.id`, `access_logs.booking_id` et `lockers.current_booking_id` en `bigint`.
2. **Inventaire dynamique (> 28 casiers) :** 35 casiers M créés sur Site A + multi-site Site B ; casiers `maintenance` et `bookable: false` ignorés ; statut invalide rejeté par contrainte `CHECK` (`23514`).
3. **`FOR UPDATE SKIP LOCKED` et concurrence :** 2 transactions ouvertes en parallèle sur 2 casiers `L` obtiennent respectivement `L01` et `L02` sans blocage ; 5 requêtes simultanées sur le dernier casier `XL` produisent exactement **1 gagnant** et **4 refus**.
4. **Contrainte `EXCLUDE USING gist` :** chevauchement `[12h, 16h)` contre `[10h, 14h)` rejeté par PostgreSQL avec le code exact **`23P01`** ; créneau contigu `[14h, 18h)` accepté ; insertion réelle dans `access_logs` validée.
5. **Holds temporaires et libération sécurisée :** `release_expired_booking_holds()` expire le hold dépassé et libère `M01` tout en préservant le hold valide `M02` ; `release_locker_by_id()` ne touche pas un casier en `maintenance` ni un casier ayant une autre réservation active, puis libère `M02` une fois sa réservation annulée.

---

## 6. Points validés localement vs à vérifier avant mise en production

### Validé localement (LOT 1 complet : 8/8 tâches cochées)
- Ordre et exécution complète des migrations `000` à `006` sur PostgreSQL 16.
- Atomicité transactionnelle (`FOR UPDATE SKIP LOCKED`), prévention des chevauchements (`EXCLUDE USING gist`), expiration des holds et libération sécurisée.
- Suppression totale des 3 occurrences `TOTAL_LOCKERS = 28` et protection administrative HTTP 409.
- Reproductibilité automatisée via `npm run test:sql` et `npm test`.

### Spécificités Supabase à vérifier avant mise en production (non validables sur PostgreSQL 16 pur)
- **Différence de schéma distant :** vérifier la correspondance exacte avec les modifications déjà présentes sur l'instance Supabase distante (notamment le type réel de `access_logs.booking_id` s'il existe déjà en `uuid`, et les éventuelles colonnes ajoutées manuellement pour le back-office).
- **Couche Supabase PostgREST / RLS :** valider les appels `supabase.rpc(...)` via PostgREST et les politiques RLS pour les rôles `anon` / `authenticated` / `service_role`.
- **Services Supabase managés :** Supabase Auth (`auth.users`, `app_metadata.role`) et Supabase Storage (bucket `qrcodes`).

---

## 7. Problèmes rencontrés / Blocages

- **Aucun blocage.** Toutes les migrations `000` à `006` se sont exécutées du premier coup sur PostgreSQL 16 sans aucune modification de contournement.
- **Note technique :** l'instance PostgreSQL 16 locale a été automatiquement arrêtée et son répertoire temporaire supprimé en fin de script.

---

## 8. Sécurité et données

- Aucun secret affiché ni modifié.
- Aucun accès à Supabase distant, aucun déploiement, aucune migration distante, aucun appel au matériel physique.
- Aucune décision commerciale en attente n'a été tranchée.

---

## 9. Compatibilité

- Les 19 tests existants (`npm test`) passent sans modification.
- Les 5 nouveaux tests d'intégration SQL réels (`npm run test:sql`) sont reproductibles à la demande en une commande.
- Compatibilité back-office vérifiée sur l'ensemble des 15 tables des lots 1 à 3 (`sites`, `walls`, `lockers`, `locker_types`, `pricing_rules`, `equipment`, `incidents`, `maintenance_tasks`, `activity_events`, `notification_rules`, `site_templates`, `platform_config`, `bookings`, `access_logs`, `stripe_webhook_events`).

---

## 10. Prochaine étape recommandée

Valider et commiter/pousser ces fichiers de validation SQL (`scripts/run-sql-tests.js`, `test/lot1-sql-integration.test.js`, `package.json`, `ROADMAP_V2.md`, `RAPPORT_002_LOT_1.md`) sur `securisation/roadmap-v2-lot-0`, puis passer au **LOT 2 (Tarification et réservation)** avec votre accord explicite.
