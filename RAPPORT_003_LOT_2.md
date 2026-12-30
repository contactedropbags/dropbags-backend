# RAPPORT 003 — LOT 2 : Tarification, dépassements, statut `unclaimed` et réservation

**Date :** 30 décembre 2026  
**Branche Git :** `securisation/roadmap-v2-lot-0` (aucun commit ni push effectué — en attente de validation)  
**Feuille de route officielle :** [`ROADMAP_V2.md`](./ROADMAP_V2.md)  
**Référence fonctionnelle :** [`FLOW_V1.md`](./FLOW_V1.md)

---

## 1. Travail effectué

1. **Migration SQL `migrations/007_lot2_site_pricing_and_booking_fields.sql`** (strictement additive, validée sur PostgreSQL 16 local isolé, **non exécutée sur Supabase distant**) :
   - Table `public.site_pricing` : modes `fixed` (prix unique + durée configurable `fixed_duration_hours`) et `packages` (**`2h`, `4h`, `6h`, `24h`**), paramètres de dépassement configurables (`overtime_grace_minutes` défaut 10, `overtime_hourly_cents`, `max_duration_hours` défaut 72, >= 24), unicité `(site_id, size_code)`, RLS activé.
   - Colonnes additives sur `public.bookings` : `formula`, `amount_cents`, `currency`, `unclaimed_at`, `retrieved_by_admin_at`, `retrieved_by_admin_email`, `retrieval_notes`.
   - Statut `'unclaimed'` intégré dans la contrainte `lockers_status_allowed_check`, la contrainte `EXCLUDE USING gist`, `reserve_available_locker` et `release_locker_by_id` afin qu'un casier `unclaimed` ne soit **jamais** réattribué ni libéré automatiquement.
2. **Moteur de tarification et dépassements `src/services/pricingService.js`** :
   - Aucun tarif commercial codé en dur.
   - Ajout du forfait **`2h`** (`PACKAGE_DURATIONS`).
   - `calculateQuote()` conserve toutes les conditions tarifaires dans `pricingSnapshot` (version 2 : `overtimeGraceMinutes`, `overtimeHourlyCents`, `dailyCapCents`, `maxDurationHours`).
   - `calculateOvertimeCharge()` :
     - Mode `fixed` : aucun supplément horaire appliqué.
     - Mode `packages` : tolérance configurable (10 min), puis facturation à l'heure entamée (ex. 2 €/h) plafonnée au tarif 24 h par période de 24 h depuis le début de la réservation, sur les jours 1, 2 et 3 jusqu'à `maxDurationHours` (72 h), arrêt automatique de facturation au-delà de 72 h avec `recommendedStatus: "unclaimed"` (aucun encaissement Stripe implémenté dans ce lot).
   - `validateCustomerInfo()` & `normalizeInternationalPhone()` : nom, prénom, email unique (validation syntaxique stricte), numéros internationaux normalisés en **E.164** sans restriction au `+33`, aucune création de compte obligatoire.
   - Conversion de fuseaux horaires IANA (`Europe/Paris`, hiver CET / été CEST).
3. **Gestion du statut `unclaimed` (`src/services/bookingService.js`, `src/services/lockerService.js`, `src/services/adminLotService.js`, `src/services/availabilityService.js`, `src/routes/adminRoutes.js`)** :
   - `markBookingUnclaimed()` : bascule le booking et le casier en `unclaimed`, crée une alerte administrative dans `incidents` (`unclaimed_luggage`, sévérité `high`) et journalise l'événement dans `activity_events`.
   - `confirmUnclaimedRetrieval()` : historise le retrait administratif (`retrieved_by_admin_at`, `retrieved_by_admin_email`, `retrieval_notes`, statut `completed`) et remet le casier en `available` **uniquement après cette confirmation**.
   - Routes back-office : `POST /api/admin/bookings/:id/unclaimed` et `POST /api/admin/bookings/:id/confirm-retrieval` (`requireOperator`).
4. **API publiques et back-office (`src/routes/publicSiteRoutes.js`, `src/routes/adminRoutes.js`, `src/server.js`)** :
   - `GET /api/sites`, `GET /api/sites/:siteId/availability`, `POST /api/quotes`, `POST /api/reservations`.
   - `GET /api/admin/sites/:id/pricing`, `PUT /api/admin/sites/:id/pricing/:sizeCode` (`requireAdminOnly`).
5. **Documentation mise à jour** :
   - `FLOW_V1.md` aligné sur les nouvelles règles définitives.
   - `ROADMAP_V2.md` mis à jour : LOT 2 complété et coché ; fonctionnalités de page de confirmation sécurisée, détection d'emails non distribués, correction email, SMS/WhatsApp avec secours, partage sécurisé et désactivation des accès `unclaimed` inscrites au **LOT 4** (non développées maintenant).

---

## 2. Fichiers modifiés

| Fichier | Rôle de la modification |
|---|---|
| `src/services/bookingService.js` | Persistance `formula`/`amount_cents`/`currency`/`pricing_snapshot`, ajout de `markBookingUnclaimed` et `confirmUnclaimedRetrieval` |
| `src/services/lockerService.js` | Inclusion de `unclaimed` dans `BLOCKING_BOOKING_STATUSES` et protection contre la libération automatique |
| `src/services/adminLotService.js` | Inclusion de `unclaimed` dans `BLOCKING_BOOKING_STATUSES` |
| `src/routes/adminRoutes.js` | Routes pricing site/taille + routes `unclaimed` et `confirm-retrieval` |
| `src/server.js` | Montage de `publicSiteRoutes` sur `/api` |
| `package.json` | Ajout de `test/lot2-pricing-reservation.test.js` dans `npm test` |
| `scripts/run-sql-tests.js` | Inclusion de `test/lot2-sql-integration.test.js` dans `npm run test:sql` |
| `FLOW_V1.md` | Mise à jour des règles de tarification (2h/4h/6h/24h, dépassements, `unclaimed`, E.164, accès LOT 4) |
| `ROADMAP_V2.md` | Finalisation LOT 2 et inscription des nouvelles tâches d'accès/notifications dans LOT 4 |

---

## 3. Fichiers créés ou supprimés

- **Créés :**
  - `migrations/007_lot2_site_pricing_and_booking_fields.sql`
  - `src/services/pricingService.js`
  - `src/services/availabilityService.js`
  - `src/routes/publicSiteRoutes.js`
  - `test/lot2-pricing-reservation.test.js`
  - `test/lot2-sql-integration.test.js`
  - `RAPPORT_003_LOT_2.md`
- **Supprimés :** aucun.

---

## 4. Base Supabase & validation PostgreSQL 16 locale

- **Aucune connexion à Supabase distant.**
- **Validation réelle sur PostgreSQL 16 local isolé (`npm run test:sql`)** : migrations `000` à `007` exécutées sans erreur ; contraintes `site_pricing` (`package_2h_cents`, `max_duration_hours >= 24`, prix > 0, unicité `(site_id, size_code)`), immuabilité du `pricing_snapshot`, blocage absolu des casiers `unclaimed` et libération uniquement après confirmation administrative validés.
- Instance temporaire arrêtée et supprimée automatiquement.

---

## 5. Tests réalisés

| Suite | Tests | Résultat |
|---|---:|---|
| `test/lot0-security.test.js` (LOT 0) | 10 | ✅ 10/10 réussis (préservés) |
| `test/lot1-inventory.test.js` (LOT 1 unitaire) | 9 | ✅ 9/9 réussis (préservés) |
| `test/lot2-pricing-reservation.test.js` (LOT 2 unitaire & API) | 10 | ✅ 10/10 réussis |
| `test/lot1-sql-integration.test.js` (LOT 1 SQL réel PG 16) | 5 | ✅ 5/5 réussis (préservés) |
| `test/lot2-sql-integration.test.js` (LOT 2 SQL réel PG 16) | 2 | ✅ 2/2 réussis |
| `node --check` sur tous les fichiers `src/` et `test/` | Tous | ✅ 0 erreur |

**Total :** **36 / 36 tests réussis** (0 échec).

---

## 6. Points restant à valider avant la suite

- **Décisions commerciales restant à préciser pour le LOT 3 :**
  - Modalité d'encaissement Stripe des éventuels suppléments de dépassement (ex. lien de paiement dédié à la sortie ou en étape ultérieure ; le LOT 3 porte d'abord sur le paiement initial Stripe Checkout).
  - Règles d'annulation / remboursement.
- **LOT 3 à LOT 6 :** non commencés.

---

## 7. Problèmes rencontrés

- Aucun blocage ni test échoué.

---

## 8. Sécurité et données

- Aucun secret affiché ni modifié.
- Aucun tarif commercial codé en dur.
- Aucun paiement réel, aucune connexion distante, aucun appel matériel, aucun déploiement.

---

## 9. Compatibilité

- Les 24 tests antérieurs (LOT 0 + LOT 1) passent sans modification.
- Le schéma `007` reste strictement additif vis-à-vis des tables existantes.

---

## 10. Prochaine étape recommandée

Valider, commiter et pousser ce **LOT 2 finalisé** sur `securisation/roadmap-v2-lot-0`, puis lancer le **LOT 3 (Stripe Checkout)** après votre feu vert.
