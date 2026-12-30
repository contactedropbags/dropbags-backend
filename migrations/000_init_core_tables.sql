-- DropBags — Migration initiale socle (reproductibilité sur base de test isolée)
-- Strictement idempotente (CREATE TABLE IF NOT EXISTS) : ne modifie ni ne supprime aucune donnée existante.
-- À exécuter avant les migrations 001 à 006 sur un environnement vierge.

create table if not exists public.bookings (
  id bigserial primary key,
  email text not null,
  phone text,
  first_name text,
  last_name text,
  user_id uuid,
  status text not null default 'pending',
  locker_number text,
  "qrToken" text,
  pin text,
  qr_url text,
  "expiresAt" timestamptz,
  arrival_date text,
  arrival_time text,
  "arrivalWindowEnd" timestamptz,
  payment_intent_id text,
  checkout_started_at timestamptz,
  checkout_deadline_at timestamptz,
  checkout_decision text,
  created_at timestamptz not null default now()
);

create table if not exists public.stripe_webhook_events (
  id text primary key,
  event_type text not null,
  created_at timestamptz not null default now()
);

-- Correction de l'incohérence historique : booking_id en bigint (aligné sur bookings.id)
create table if not exists public.access_logs (
  id uuid primary key default gen_random_uuid(),
  booking_id bigint references public.bookings(id) on delete set null,
  method text not null,
  allowed boolean not null,
  reason text,
  door_opened boolean not null default false,
  source text not null default 'api',
  created_at timestamptz not null default now()
);

create index if not exists idx_bookings_status on public.bookings (status);
create index if not exists idx_bookings_qr_token on public.bookings ("qrToken");
create index if not exists idx_bookings_pin on public.bookings (pin);
create index if not exists idx_access_logs_booking_id on public.access_logs (booking_id);
create index if not exists idx_access_logs_created_at on public.access_logs (created_at desc);

-- Sécurité RLS (le client serveur service_role conserve l'accès complet)
alter table public.bookings enable row level security;
alter table public.stripe_webhook_events enable row level security;
alter table public.access_logs enable row level security;
