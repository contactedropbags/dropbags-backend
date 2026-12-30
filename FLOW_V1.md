# FLOW V1 — Parcours de référence DropBags

**Date :** 30 décembre 2026  
**Statut :** décrit par le client (vous), **à valider** sur les points de la section 6.  
**Portée :** ce document décrit le parcours cible. Aucun code n'est modifié.

## 1. Les quatre acteurs

| Acteur | Rôle dans le flux |
|---|---|
| Back-office (Lovable) | Configure chaque site : tailles et tarifs |
| Web app client (Lovable) | Collecte la réservation et redirige vers Stripe Checkout |
| Backend DropBags | Cerveau : prix, blocage du casier, webhook, QR/PIN, email, règles d'ouverture |
| Matériel (porte, casiers) | Exécute les ordres d'ouverture. **Simulé pour l'instant** |

## 2. Configuration (back-office, par site)

- Tailles possibles : **S, M, L, XL**.
- Pour chaque taille d'un site, un seul mode de tarification :
  - **Mode fixe** : prix unique pour une durée configurable par site/taille (aucune tarification horaire de dépassement appliquée).
  - **Mode forfaitaire** : forfaits **2 h, 4 h, 6 h et 24 h** configurables depuis le back-office.
- **Dépassements en mode forfaitaire** (paramètres configurables par site/taille, conservés dans le `pricing_snapshot`) :
  - Tolérance de **10 minutes** après l'expiration du forfait initial.
  - À partir de la 11e minute : facturation de **2 € par heure supplémentaire entamée**, plafonnée au tarif journalier (24 h) pour chaque période de 24 h comptée depuis le début de la réservation.
  - Même fonctionnement pour la 2e journée (24 h à 48 h) et la 3e journée (48 h à 72 h).
  - **Durée maximale de 72 heures** : arrêt de la facturation automatique au-delà de 72 h.
- **Bagages non récupérés après 72 heures (statut `unclaimed`)** :
  - Le casier passe en statut `unclaimed` et reste strictement indisponible pour toute nouvelle réservation.
  - Alerte administrative déclenchée ; intervention manuelle obligatoire ; historisation du retrait des bagages.
  - Remise en disponibilité du casier **uniquement après confirmation administrative** (jamais de libération automatique).
- Tous les prix sont **modifiables** par l'administrateur. Une modification tarifaire ne modifie jamais les réservations existantes (`pricing_snapshot`).
- Le backend est la seule source de vérité du prix. Le front ne calcule rien.

## 3. Parcours client

1. Le client choisit le **lieu**, la **date et l'heure**, la **taille** (et la formule en mode forfaitaire).
2. Il renseigne **nom, prénom, e-mail** (saisie unique avec validation syntaxique) et **téléphone international** (normalisé en format E.164, aucune restriction au préfixe `+33`). Aucune création de compte obligatoire.
3. Il est redirigé vers **Stripe Checkout** pour payer.

## 4. Traitement par le backend

1. **Calcule le prix** à partir de la configuration du site (taille, formule) et fige les conditions dans `pricing_snapshot`.
2. **Bloque un casier** disponible pendant le paiement.
3. **Libère le casier** si le paiement échoue, est abandonné ou expire.
4. **Attend le webhook Stripe vérifié.** Le retour du navigateur n'est jamais une preuve de paiement.
5. Après le webhook : **génère le QR code et le PIN**, affiche la page de confirmation sécurisée et envoie les accès via **Resend** (et optionnellement SMS/WhatsApp selon le choix du client en LOT 4, avec secours et partage sécurisé). Un échec de transmission ne remet jamais en cause une réservation payée.

Le paiement est **complet et définitif dès le Checkout**. L'ancienne empreinte de 15 € avec capture finale est **supprimée**.

## 5. Parcours sur place

1. **Scan à l'entrée** (porte) : le backend vérifie paiement, période et validité, puis ordonne l'ouverture de la porte.
2. **Scan au lecteur des casiers** : le backend identifie la réservation. Le client choisit :
   - **« Ouvrir et continuer »** : le casier s'ouvre, la location continue (hypothèse H1 en section 6).
   - **« Ouvrir et partir »** : le casier s'ouvre, la location est **terminée**, QR code et PIN sont **invalidés**.

```mermaid
sequenceDiagram
    participant C as Client (web app)
    participant B as Backend DropBags
    participant S as Stripe Checkout
    participant M as Matériel (simulé)
    C->>B: lieu, date/heure, taille, coordonnées
    B->>B: calcule le prix, bloque un casier
    B->>S: crée la session Checkout (montant calculé)
    C->>S: paiement
    alt paiement échoué, abandonné ou expiré
        S-->>B: webhook (expiration / échec)
        B->>B: libère le casier
    else paiement réussi
        S-->>B: webhook vérifié
        B->>B: confirme, génère QR et PIN
        B-->>C: e-mail (QR + PIN)
    end
    C->>M: scan porte
    M->>B: validation
    B-->>M: ordre d'ouverture porte
    C->>M: scan lecteur casiers
    M->>B: identification
    alt ouvrir et continuer
        B-->>M: ouvre le casier, location continue
    else ouvrir et partir
        B-->>M: ouvre le casier, location terminée, QR et PIN invalidés
    end
```

## 6. Points à confirmer avant de coder

| # | Question | Hypothèse retenue en attendant |
|---|---|---|
| H1 | Seul « ouvrir et partir » termine la location et invalide QR/PIN ? Votre phrase peut aussi se lire pour les deux choix. | Oui : « continuer » garde QR/PIN valides jusqu'à la fin de la période payée |
| H2 | Le client choisit-il la formule (4 h, 6 h, 24 h) dans le parcours ? Elle n'apparaît pas dans la liste des champs. | Oui, la formule est un champ obligatoire quand le site est en forfaits |
| H3 | Quelle durée couvre un « prix fixe par taille » ? | À définir (ex. 24 h) |
| H4 | Le casier précis est-il attribué **à la réservation** (et pas à la porte) ? Cela inverse la règle actuelle « attribution tardive ». | Oui, attribué et bloqué à la réservation, pour la période payée |
| H5 | La période de blocage part-elle de la date/heure choisie ou du premier scan ? | De la date/heure choisie, pour la durée de la formule |
| H6 | Que se passe-t-il à la fin de la période payée sans choix « partir » (dépassement, supplément, blocage) ? | Non défini : aucune règle codée tant que non décidé |
| H7 | Annulation et remboursement ? Prolongation (nouveau paiement) ? | Non définis |
| H8 | Durée du blocage pendant le paiement ? | Alignée sur l'expiration de la session Checkout (30 min minimum chez Stripe) |
| H9 | E-mails : un seul (QR + PIN) ou aussi confirmation de paiement, prolongation, clôture ? | Un seul e-mail (QR + PIN) |

## 7. Règles techniques qui découlent du flux

- Le casier bloqué a un état « retenu » avec une **date d'expiration**. Une tâche planifiée libère les blocages expirés.
- Sur « abandon » côté navigateur : le backend demande à Stripe d'expirer la session, puis libère. Si un paiement arrive en même temps, **le webhook vérifié prévaut**.
- Les webhooks restent signés et idempotents. Un webhook reçu deux fois ne génère qu'un seul QR/PIN et un seul e-mail.
- Une erreur d'e-mail ne doit jamais annuler un paiement confirmé : le message est mis en file ou réessayé.
- Le matériel étant simulé, aucune étape n'est validée sur le vrai matériel (voir section 8).

## 8. Ce que ce flux change dans la feuille de route

### Phase 2 — Données
- **Nouveau modèle de prix par site et par taille** : mode fixe ou forfaits 4/6/24 h. Il remplace `pricing_rules` (horaire + plafond, `004`) et `locker_types.pricing` (`003`).
- **Blocage de casier avec expiration** : nouvel état « retenu » et date d'expiration (tâche 2.7 précisée).
- **Table des paiements** (2.11) devient indispensable : session Checkout, statut, montant.
- **Table des clients** (2.9) : à reconsidérer, car nom, prénom, téléphone et e-mail sont saisis à chaque réservation.

### Phase 3 — Tarification
- 3.1 : tailles **S, M, L, XL par site** (cohérent avec l'existant).
- 3.3 et 3.4 : prix par site et par taille, **fixe ou forfaits**.
- 3.5 : « forfait 24 h » devient « forfaits 4 h, 6 h, 24 h ».
- **3.6 (mode horaire) : OBSOLÈTE** dans ce flux.
- 3.7 à 3.9 (journées supplémentaires, prolongation, retard) : **suspendues** tant que H6 et H7 ne sont pas décidés.
- 3.10 : inchangé. Le tarif appliqué doit être enregistré à la réservation.

### Phase 4 — Moteur de réservation
- 4.5 et nouvelle donnée : **formule** (4 h, 6 h, 24 h) à choisir.
- 4.7 : la réservation provisoire devient un **blocage avec expiration**.
- 4.8 : l'attribution du casier passe **de l'ouverture au moment de la réservation** (H4).
- 4.9 : protection en base indispensable (deux clients, même casier, même période).
- 4.12 : les expirations deviennent centrales (libération des blocages non payés).
- 4.11 et 4.13 : suspendues (H7).

### Phase 5 — Stripe Checkout
- 5.1 est **décidée** : l'ancien parcours (empreinte de 15 € puis capture) est à supprimer.
- 5.2 à 5.4 : montant **calculé par le backend** et envoyé à la session Checkout.
- 5.8 : l'événement de confirmation est celui de Checkout (session complétée), vérifié par signature.
- 5.10 : paiements refusés, interrompus ou expirés **libèrent le casier**.
- 5.11 : enregistrement dans une table de paiements.

### Phase 6 — QR, PIN et accès
- 6.1 à 6.3 : QR et PIN générés **uniquement après le webhook vérifié**.
- 6.4 : le paiement est déjà complet, il n'y a plus d'attente de capture.
- 6.8 : la réouverture est liée à « ouvrir et continuer ».
- **6.10 redéfini** : le « checkout » devient le choix **« ouvrir et partir »**. Il n'y a plus de calcul de prix ni de capture à ce moment.
- 6.11 : invalidation sur « ouvrir et partir ». Le cas de la fin de période sans choix est ouvert (H6).

### Phase 7 — Matériel
- **Tout reste simulé** : 7.1 à 7.6 et 7.8 à 7.11 restent non réalisables avec le vrai matériel.
- Le simulateur doit couvrir : ouverture de la porte, ouverture d'un casier, erreur, délai dépassé, indisponibilité.
- Le simulateur doit suivre la table `lockers` (nombre et identifiants dynamiques).

### Phase 8 — E-mails
- 8.4 devient l'e-mail principal, envoyé **après** le webhook vérifié.
- 8.2 et 8.3 (confirmations de réservation et de paiement), 8.5 (prolongation), 8.6 (clôture) : **à confirmer** (H9).
- 8.8 reste obligatoire : une erreur d'e-mail ne casse ni la réservation ni le paiement.
- Les SMS restent hors périmètre.

### Phase 9 — Sécurité
- 9.6 : protéger contre les doubles requêtes sur le blocage et sur le webhook.
- 9.12 : la cohérence inclut maintenant les blocages en cours.

### Phase 10 — Tests
- Cas à ajouter : calcul du prix par taille et par formule ; blocage libéré sur paiement échoué ou expiré ; webhook en double ; choix « continuer » puis « partir » ; QR et PIN invalides après « partir ».
- 10.2 (paiement refusé) devient un test concret : le casier est libéré.

### Phase 11 — API
- **Routes publiques** : liste des sites, disponibilités (lieu, date/heure, taille, formule), devis de prix, création de la session de paiement.
- **Routes back-office** : tarifs par site et par taille.

### Phase 12 — Critères
- « Tailles et tarifs configurables » : par site, fixe ou forfaits.
- « Cycle ouverture / réouverture / récupération » : devient « continuer / partir ».
- « Intégrations matérielles du premier site testées » : **ne peut être validé qu'en simulation** tant qu'il n'y a pas de matériel. Je propose de le scinder en « validé en simulation » et « validé sur matériel réel ».

## 9. Ce que ce flux change dans ETAT_AVANCEMENT.md

> Ce fichier n'a pas été modifié. Voici les changements que je propose d'y appliquer sur votre accord.

| Élément | Changement proposé |
|---|---|
| 3.6 Mode horaire | À CORRIGER → **OBSOLÈTE** |
| 3.5 Forfait 24 h | Reste MANQUANT, mais devient « forfaits 4/6/24 h » |
| 3.7, 3.8, 3.9 | MANQUANT, marqués « en attente de décision » (H6, H7) |
| 4.5 Taille | Reste MANQUANT, avec ajout de la formule |
| 4.8 Attribution | À CORRIGER : l'attribution doit se faire à la réservation |
| 4.11, 4.13 | MANQUANT, « en attente de décision » (H7) |
| 5.1 Ancien parcours | Reste À CORRIGER, mais la suppression est **décidée** |
| 6.10 Checkout | Redéfini : choix « ouvrir et partir », sans capture |
| Phase 7 | Aucun changement de statut ; mention « simulé uniquement » |
| Phase 12, critère matériel | Scindé en simulation / matériel réel |
| Section 6 « Code obsolète » | Devient une **liste à supprimer** (voir ci-dessous) |
| A3 (`close-locker` public) | La route n'a plus d'usage dans ce flux : **suppression recommandée** plutôt que protection |
| A4 (`create-test-payment`) | Appartient à l'ancien parcours : **suppression recommandée** |
| Priorités 3, 4 et 5 | Réécrites autour du blocage de casier, du modèle de prix par taille/formule et de Checkout |

**Code à supprimer ou remplacer avec ce flux :**
- Capture finale : `closeLocker`, `calculatePrice`, `capturePayment` ; la route `POST /api/close-locker`.
- Empreinte de 15 € : `createPaymentIntent` ; `POST /payment/intent` ; `POST /payment/create-test-payment`.
- Fenêtre de décision de 3 minutes : routes `/api/access/pickup`, `/continue`, `/finalize`, `/checkout-state` ; `processExpiredCheckouts` et sa tâche toutes les 30 s dans `server.js` ; colonnes `checkout_started_at`, `checkout_deadline_at`, `checkout_decision`.
- Événements de préautorisation dans `stripeWebhookRoutes.js` (remplacés par les événements Checkout).
- Modèle horaire : constantes `PRICE_PER_HOUR`, `MAX_PRICE`, `GRACE_PERIOD` ; `pricing_rules` ; `locker_types.pricing`.
- Scripts et routes de développement qui reposent sur l'ancien parcours : `scripts/dev/*`, `scripts/test-two-flows.js`, `/dev/*`, `README_DEV_TEST.md`.

## 10. Ce qui ne change pas

- Signature des webhooks et idempotence (5.7, 5.9).
- Tables `sites`, `lockers`, `locker_types` et le configurateur du back-office.
- Séparation porte / lecteur de casiers déjà construite.
- Resend pour les e-mails, SMS exclus.
- Priorité 1 de sécurité (A1, A2, A6, A13), toujours nécessaire.
