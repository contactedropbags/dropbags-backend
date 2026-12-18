-- DropBags Lot 2 — Tarification dynamique & rattachement optionnel des réservations
-- Migration strictement additive : ne supprime ni n'altère aucune donnée existante dans bookings.

create table if not exists public.pricing_rules (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  scope jsonb not null default '{"siteIds":"all","typeCodes":"all"}'::jsonb,
  hourly numeric not null default 3,
  daily_cap numeric not null default 15,
  min_minutes integer not null default 60,
  max_hours integer not null default 72,
  free_minutes integer not null default 15,
  promo jsonb,
  active boolean not null default true,
  created_at timestamptz not null default now()
);

alter table public.bookings
  add column if not exists site_id uuid references public.sites(id) on delete set null;

alter table public.bookings
  add column if not exists locker_id uuid references public.lockers(id) on delete set null;

alter table public.bookings
  add column if not exists pricing_snapshot jsonb;

-- Index
create index if not exists idx_bookings_site_id on public.bookings (site_id);
create index if not exists idx_bookings_locker_id on public.bookings (locker_id);

-- Sécurité RLS sur pricing_rules (bookings existant non modifié)
alter table public.pricing_rules enable row level security;
