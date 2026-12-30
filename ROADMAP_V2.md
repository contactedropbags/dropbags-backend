# ROADMAP V2 — Feuille de route officielle DropBags Backend

**Statut :** Feuille de route officielle unique  
**Référence fonctionnelle :** [`FLOW_V1.md`](./FLOW_V1.md)  
**Archives :** Les anciennes feuilles de route sont archivées dans [`docs/archive/`](./docs/archive/README.md) sans suppression.  
**Règle de suivi :** Une tâche ne peut être cochée `[x]` qu'après implémentation **et** validation effective par des tests. Aucun lot ne démarre sans accord explicite.

---

## Décisions commerciales encore en attente (ne pas trancher dans le code)

- Règles d'annulation et de remboursement.
- Modalités d'encaissement Stripe des suppléments de dépassement (à traiter lors du LOT 3 / évolution paiement).
- Nombre exact d'emails transactionnels au-delà de l'email principal d'accès (QR + PIN).

---

## LOT 0 — Sécurisation immédiate (Priorité absolue)

**Objectif :** Éliminer les failles critiques de sécurité et sécuriser le développement local avant toute évolution fonctionnelle.

- [x] **0.1** Retirer les logs contenant des secrets et données d'accès (`STRIPE_SECRET_KEY`, `API_KEY`, `x-api-key`, PIN, tokens QR, URLs QR).
- [x] **0.2** Désactiver les routes financières dangereuses (`POST /api/close-locker` et `POST /payment/create-test-payment`).
- [x] **0.3** Sécuriser les routes d'ouverture (contrôle centralisé paiement/statut/expiration avant ouverture dans `openLockerForStay` ; vérification explicite du succès matériel dans la commande admin `runLockerRemoteCommand`).
- [x] **0.4** Appliquer les permissions administratives par rôle (`requireRole` sur les routes `/api/admin/*`).
- [x] **0.5** Isoler l'authentification Supabase (`signInWithPassword` / `refreshSession`) du client serveur `service_role`.
- [x] **0.6** Désactiver explicitement les envois SMS pour la V1 (hors périmètre lancement).
- [x] **0.7** Garantir l'utilisation des mocks par défaut en environnement de développement et de test (`ACCESS_CONTROL_PROVIDER` et `KEYNIUS_PROVIDER`).
- [x] **0.8** Préparer et exécuter les tests automatisés hors ligne (`npm test` avec `node --test`) couvrant chaque point du LOT 0.

**Critère de validation du LOT 0 :** Aucune ouverture ou opération financière sensible ne peut être déclenchée sans les contrôles correspondants, aucun secret n'est logué et tous les tests hors ligne du LOT 0 réussissent.

---

## LOT 1 — Supabase et inventaire des casiers

**Objectif :** Remplacer l'attribution en mémoire (28 casiers) par un inventaire persistant, multisite et transactionnel dans Supabase.

- [x] **1.1** Vérifier le schéma sur un environnement de test isolé *(validé localement sur PostgreSQL 16 isolé via `npm run test:sql` — migrations 000 à 006 + 5 tests SQL réels réussis ; correspondance avec le schéma Supabase distant, RLS PostgREST/Auth/Storage à vérifier avant mise en production)*.
- [x] **1.2** Réutiliser les migrations 003 à 005 et compléter les migrations manquantes (`bookings`, `access_logs`, `stripe_webhook_events`) *(migrations `000` à `006` exécutées sans erreur sur PostgreSQL 16 isolé)*.
- [x] **1.3** Relier les réservations aux sites (`site_id`) et casiers (`locker_id`) *(vérifié par tests unitaires et SQL réels)*.
- [x] **1.4** Supprimer les trois limites codées en dur de 28 casiers (`lockerService.js`, `mockKeyniusProvider.js`, `devResetService.js`) *(vérifié par tests unitaires et SQL réels avec 35 casiers)*.
- [x] **1.5** Implémenter l'attribution transactionnelle en base *(RPC `reserve_available_locker` avec `FOR UPDATE SKIP LOCKED` validée sur PostgreSQL 16 réel avec 5 transactions simultanées)*.
- [x] **1.6** Empêcher les chevauchements de réservations au niveau de la base de données *(contrainte `EXCLUDE USING gist` validée sur PostgreSQL 16 réel : rejet `23P01` sur chevauchement, acceptation sur créneau contigu)*.
- [x] **1.7** Gérer les blocages temporaires avec expiration pendant le paiement *(`hold_expires_at` + `release_expired_booking_holds` validés sur PostgreSQL 16 réel)*.
- [x] **1.8** Protéger les casiers réservés contre les modifications ou suppressions administratives incompatibles *(HTTP 409 `LOCKER_HAS_ACTIVE_BOOKING` + `release_locker_by_id` validés)*.

**Critère de validation du LOT 1 :** Deux clients essayant de réserver simultanément le dernier casier disponible ne peuvent jamais obtenir deux réservations incompatibles.

---

## LOT 2 — Tarification et réservation

**Objectif :** Aligner la tarification et la création de réservation sur `FLOW_V1.md` (mode fixe pour durée configurable ou mode forfaitaire 2 h / 4 h / 6 h / 24 h avec dépassements configurables et statut `unclaimed` après 72 h).

- [x] **2.1** Configuration tarifaire par site et par taille (`S`, `M`, `L`, `XL`) *(table `site_pricing`, routes `GET/PUT /api/admin/sites/:id/pricing`, validé par tests unitaires et SQL réels)*.
- [x] **2.2** Support du prix fixe par taille (durée configurable, sans supplément horaire) et des forfaits **2 h, 4 h, 6 h et 24 h** avec règles de dépassement configurables (tolérance 10 min, 2 €/h entamée, plafond journalier 24 h par période depuis le début, max 72 h, arrêt facturation > 72 h) *(validé par tests unitaires et SQL réels)*.
- [x] **2.3** Gestion des tailles disponibles par site et statut métier `unclaimed` après 72 h (casier indisponible, alerte admin, historisation du retrait, libération uniquement après confirmation admin) *(validé par tests unitaires et PostgreSQL 16 réel)*.
- [x] **2.4** Validation stricte des coordonnées client (nom, prénom, email unique, téléphone international normalisé en E.164 sans restriction `+33`, aucun compte obligatoire) *(validé par tests)*.
- [x] **2.5** Gestion des dates, heures et fuseaux horaires *(`zonedLocalToUtcDate` / `resolveReservationWindow` via `Intl.DateTimeFormat`, testé CET hiver et CEST été)*.
- [x] **2.6** Calcul du prix et des dépassements exclusivement côté serveur (`pricingService`) *(sans encaissement Stripe des suppléments dans ce lot, validé par tests)*.
- [x] **2.7** Sauvegarde complète et immuable des conditions tarifaires (`pricing_snapshot`) sur chaque réservation *(validé par tests unitaires et PostgreSQL 16 réel)*.
- [x] **2.8** API publique de consultation des sites *(`GET /api/sites`, sites en ligne + tailles et tarifs configurés)*.
- [x] **2.9** API publique des disponibilités *(`GET /api/sites/:siteId/availability`, filtrage période, maintenance, `unclaimed` et holds expirés)*.
- [x] **2.10** API publique de devis tarifaire *(`POST /api/quotes`, prix serveur + disponibilité)*.
- [x] **2.11** Création d'une réservation provisoire avec blocage temporaire *(`POST /api/reservations` → `pending_payment`, hold atomique LOT 1, `amount_cents` et `pricing_snapshot` prêts pour LOT 3 Stripe Checkout)*.

**Critère de validation du LOT 2 :** Une modification tarifaire dans le back-office est prise en compte immédiatement pour les nouvelles réservations, sans modifier les anciennes.

---

## LOT 3 — Stripe Checkout

**Objectif :** Remplacer l'ancienne préautorisation de 15 € / capture par un paiement immédiat via Stripe Checkout confirmé par webhook vérifié.

- [ ] **3.1** Suppression du parcours de préautorisation 15 € et capture finale.
- [ ] **3.2** Création des sessions Stripe Checkout depuis le backend avec le montant calculé.
- [ ] **3.3** Création et alimentation de la table indépendante `payments`.
- [ ] **3.4** Réutilisation de la vérification de signature webhook Stripe.
- [ ] **3.5** Traitement de `checkout.session.completed` avec contrôle du statut payé, du montant, de la devise et de la réservation.
- [ ] **3.6** Gestion idempotente des événements dupliqués ou reçus dans le désordre.
- [ ] **3.7** Gestion des abandons, paiements échoués et sessions expirées (libération du casier).
- [ ] **3.8** Réconciliation des paiements et blocages temporaires.

**Critère de validation du LOT 3 :** Un paiement confirmé produit une seule réservation valide. Un paiement définitivement abandonné ou expiré libère le casier. Un paiement tardif ne peut jamais provoquer une double attribution.

---

## LOT 4 — QR, PIN, Resend et transmission des accès

**Objectif :** Générer les accès sécurisés uniquement après paiement confirmé, fiabiliser leur transmission multi-canal et garantir qu'aucun échec d'envoi n'annule une réservation payée.

- [ ] **4.1** Génération des accès QR et PIN uniquement après confirmation du paiement par webhook.
- [ ] **4.2** PIN généré de manière cryptographique avec unicité sur les réservations actives.
- [ ] **4.3** Génération locale des QR codes (sans dépendance à un service externe).
- [ ] **4.4** Page de confirmation sécurisée affichant le QR code et le PIN.
- [ ] **4.5** Email automatique via Resend contenant le QR code, le PIN et les informations utiles.
- [ ] **4.6** Journal des notifications en base (`notifications`) et suivi des statuts de distribution depuis le back-office.
- [ ] **4.7** Détection des emails non distribués, file d'attente / réessais automatiques (ne bloque jamais une réservation payée).
- [ ] **4.8** Correction sécurisée de l'adresse email et renvoi des accès depuis le back-office ou le parcours sécurisé.
- [ ] **4.9** Réception supplémentaire des accès par SMS ou WhatsApp selon le choix du client, avec secours SMS en cas d'échec WhatsApp (avec accord du client).
- [ ] **4.10** Partage sécurisé des accès avec une personne de confiance.
- [ ] **4.11** Désactivation des accès automatiques pour les réservations en statut `unclaimed`.

**Critère de validation du LOT 4 :** Une indisponibilité de Resend ou d'un canal secondaire ne remet jamais en cause un paiement confirmé ni la réservation associée.

---

## LOT 5 — Parcours physique simulé

**Objectif :** Finaliser et tester de bout en bout le parcours sur place (porte + terminal casiers) avec les mocks avant connexion au matériel réel.

- [ ] **5.1** Premier scan à l'entrée (ouverture de porte uniquement).
- [ ] **5.2** Second scan au terminal casiers (identification uniquement).
- [ ] **5.3** Action « Ouvrir et continuer » (réouvertures autorisées pendant la période payée).
- [ ] **5.4** Action « Ouvrir et terminer » (clôture définitive sans appel Stripe, révocation QR/PIN).
- [ ] **5.5** Vérification du site concerné et de la période autorisée (début et fin).
- [ ] **5.6** Protection contre les doubles scans et doubles commandes d'ouverture.
- [ ] **5.7** Gestion des erreurs matérielles, timeouts et réponses incertaines.
- [ ] **5.8** Simulation des états physiques et synchronisation avec la base de données.
- [ ] **5.9** Simulation dynamique des casiers configurés dans le back-office (multisite).

**Critère de validation du LOT 5 :** Le parcours complet fonctionne avec les mocks, y compris les réouvertures et le refus définitif des accès après clôture.

---

## LOT 6 — Recette et préparation de la production

**Objectif :** Valider la fiabilité globale avant ouverture commerciale et intégration du matériel pilote.

- [ ] **6.1** Suite de tests automatisés complète (parcours nominaux et cas d'erreur).
- [ ] **6.2** Tests Stripe Checkout en environnement de test.
- [ ] **6.3** Tests Resend contrôlés.
- [ ] **6.4** Vérification de bout en bout avec le back-office Lovable.
- [ ] **6.5** Documentation stable du contrat API.
- [ ] **6.6** Tests de concurrence et de redémarrage serveur.
- [ ] **6.7** Vérification complète des permissions et de la sécurité.
- [ ] **6.8** Surveillance des erreurs et logs structurés avec identifiant de requête.
- [ ] **6.9** Procédures de reprise et de retour arrière.
- [ ] **6.10** Validation ultérieure du matériel réel sur site pilote (hors périmètre simulation).

**Critère de validation du LOT 6 :** Le parcours est reproductible, les incidents sont identifiables et les opérations peuvent être récupérées sans perte de réservation.
