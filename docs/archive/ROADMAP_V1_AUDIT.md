> **ARCHIVE — OBSOLÈTE**  
> Ce document est une copie d'archive de `dropbags-backend-audit/ROADMAP.md` (conservé à son emplacement d'origine sans suppression).  
> Il est remplacé par la feuille de route officielle unique : [`ROADMAP_V2.md`](../../ROADMAP_V2.md).

---

# Feuille de route — priorités avant app web et back-office

Légende : **P0** bloquant · **P1** fondation produit · **P2** industrialisation · **P3** confort.

Les items s’appuient sur le code **working tree** (pas seulement HEAD Git).

---

## P0 — Stabiliser ce qui existe

| # | Tâche | Pourquoi |
|---|--------|----------|
| 0.1 | **Committer / brancher** tout le working tree | `origin/main` (mai 2026) n’a pas le flow casier |
| 0.2 | Corriger le flow dev Stripe : confirmer le PI **ou** ne pas appeler capture si `requires_payment_method` | Bloque Open & Leave E2E |
| 0.3 | Retester identify / Stay / Leave / finalize avec PI `requires_capture` | Preuve manquante sur checkoutTime / duration / price / paymentCapturedAt |
| 0.4 | Retirer les `console.log` de `STRIPE_SECRET_KEY` et `API_KEY` | Fuite secrets |
| 0.5 | Protéger `POST /api/close-locker` et `POST /payment/create-test-payment` | Routes publiques dangereuses |
| 0.6 | Trancher `closed` vs `paid` (`markBookingCaptured`) | Accès post-checkout incohérent |

---

## P1 — Modèle métier pour back-office (ne plus figer 28 casiers)

| # | Tâche | Notes |
|---|--------|-------|
| 1.1 | Tables `sites`, `lockers`, `pricing_rules` | Remplacer `TOTAL_LOCKERS = 28` RAM |
| 1.2 | Attribution : premier casier **libre en DB** (+ optionnellement état fabricant) | Multi-instance |
| 1.3 | Extraire tarifs (grâce, €/h, plafond) hors constantes | BO configurera par site |
| 1.4 | Tailles de casiers (S/M/L) dans le modèle | Non présent |
| 1.5 | Snapshot tarifaire sur la réservation | Traçabilité facturation |
| 1.6 | Auth back-office (rôles) | Une `API_KEY` ne suffit pas |

Garder **dans DropBags** : réservations, règles d’accès, retards, clients — le BO ne fait que **configurer**.

---

## P1 — Paiement : Stripe Checkout

| # | Tâche | Notes |
|---|--------|-------|
| 1.7 | Spécifier le moment du paiement : à la résa (acompte/forfait) vs à la sortie | Checkout redirect convient mal au **terminal casier** |
| 1.8 | Introduire un port `PaymentProvider` | Aujourd’hui `createPaymentIntent` + `capturePayment` collés à `closeLocker` |
| 1.9 | Webhook `checkout.session.completed` → équivalent `authorized` | Remplace `amount_capturable_updated` |
| 1.10 | Décider le modèle « durée réelle » | Capture partielle **ou** forfait **ou** Payment Link au départ |
| 1.11 | Ne pas casser Open & Stay (aucun débit au dépôt) | Stay ne doit toujours pas toucher Stripe |

Recommandation : **ne pas** mixer hold 15 € et Checkout dans le même closeLocker. Choisir, migrer, tester.

---

## P1 — Fabricants (contrat minimal)

| # | Tâche | Notes |
|---|--------|-------|
| 1.12 | Interface `getLockerState` / `listAvailability` | Objectif produit : connaître l’état physique |
| 1.13 | Mapper ID fabricant ≠ numéro d’affichage | |
| 1.14 | Open déjà là ; close API si le fabricant le permet | Aujourd’hui mock only |
| 1.15 | Health / online | Pour le BO « casier HS » |
| 1.16 | Tests Akuvox + Keynius **réels** sur un site pilote | Tokens actuels non opérationnels |

L’occupation **métier** (réservation) doit rester DropBags ; l’occupation **physique** vient du fabricant.

---

## P2 — Qualité & prod

| # | Tâche |
|---|--------|
| 2.1 | Tests automatisés (Stay, Leave, porte, webhooks) |
| 2.2 | File d’attente emails (Resend ne doit pas rollback l’accès payé) |
| 2.3 | PIN crypto-secure ; rotation |
| 2.4 | RLS Supabase si un jour une clé anon est exposée |
| 2.5 | Aligner `access_logs.booking_id` sur le type réel de `bookings.id` |
| 2.6 | Brancher `templateService` ou supprimer le mort |
| 2.7 | Désactiver simulateur /dev en production (déjà conditionné — vérifier Render `NODE_ENV`) |
| 2.8 | Observabilité (sans logger les secrets) |
| 2.9 | Dockerfile / healthcheck |

---

## P3 — App web client

Hors backend actuel :

- Auth client optionnelle  
- Parcours réservation → Stripe Checkout → affichage QR/PIN  
- Statut live (casier, check-in) via API authentifiée (pas seulement `x-api-key` hardware)

Le backend devra exposer des **DTOs stables** (aujourd’hui mélange camelCase, objets booking complets, `generateAccess` qui renvoie **tout** le booking y compris tokens).

**À corriger avant l’app :** `POST /api/access/access` retourne l’objet booking brut (PIN, qrToken).

---

## Ordre suggéré

```
Git freeze working tree
  → Stripe capture E2E (P0)
  → Sécurité routes/logs (P0)
  → Modèle sites/lockers/pricing (P1)
  → Contrat Keynius status (P1)
  → Décision Checkout + implémentation (P1)
  → Tests CI (P2)
  → App web / BO (P3)
```

Ne pas démarrer le BO sur `lockerService` RAM 28 — ce serait figer exactement ce qu’il faut éviter.
