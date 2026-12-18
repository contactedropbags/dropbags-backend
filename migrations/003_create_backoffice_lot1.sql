-- DropBags Lot 1 — Sites, Murs, Types de casiers et Casiers
-- Migration strictement additive : ne supprime ni n'altère aucune donnée existante.

create table if not exists public.locker_types (
  id text primary key,
  code text not null unique,
  name text not null,
  dimensions jsonb not null,
  color text not null,
  icon text not null,
  cell_span jsonb not null,
  "order" integer not null default 0,
  available boolean not null default true,
  features jsonb not null default '[]'::jsonb,
  pricing jsonb not null,
  created_at timestamptz not null default now()
);

-- Nomenclature de départ S / M / L / XL (sans créer aucun site ni casier)
insert into public.locker_types (id, code, name, dimensions, color, icon, cell_span, "order", available, features, pricing)
values
  ('type_S', 'S', 'Petit', '{"width":300,"height":350,"depth":500}'::jsonb, 'var(--info)', 'Backpack', '{"cols":1,"rows":1}'::jsonb, 1, true, '["Sac à dos","Ordinateur portable"]'::jsonb, '{"hourly":2.5,"dailyCap":12.5,"minMinutes":60,"maxHours":72}'::jsonb),
  ('type_M', 'M', 'Moyen', '{"width":400,"height":500,"depth":600}'::jsonb, 'var(--success)', 'Briefcase', '{"cols":1,"rows":2}'::jsonb, 2, true, '["Bagage cabine","Casque"]'::jsonb, '{"hourly":3,"dailyCap":15,"minMinutes":60,"maxHours":72}'::jsonb),
  ('type_L', 'L', 'Grand', '{"width":500,"height":700,"depth":700}'::jsonb, 'var(--primary)', 'Luggage', '{"cols":2,"rows":2}'::jsonb, 3, true, '["Valise soute","2 sacs"]'::jsonb, '{"hourly":4,"dailyCap":20,"minMinutes":60,"maxHours":96}'::jsonb),
  ('type_XL', 'XL', 'Très grand', '{"width":700,"height":1000,"depth":800}'::jsonb, 'var(--warning)', 'Package', '{"cols":2,"rows":3}'::jsonb, 4, true, '["Skis","Poussette","Bagage spécial"]'::jsonb, '{"hourly":5.5,"dailyCap":28,"minMinutes":60,"maxHours":120}'::jsonb)
on conflict (id) do nothing;

create table if not exists public.sites (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  city text not null default '',
  address text not null default '',
  status text not null default 'online',
  lat double precision not null default 43.6,
  lng double precision not null default 5.5,
  timezone text not null default 'Europe/Paris',
  currency text not null default 'EUR',
  vat_rate numeric not null default 20,
  opening_hours jsonb not null default '{"always":true,"days":[],"exceptions":[]}'::jsonb,
  locker_type_ids jsonb not null default '["type_S","type_M","type_L","type_XL"]'::jsonb,
  pricing_rule_ids jsonb not null default '[]'::jsonb,
  last_activity_at timestamptz not null default now(),
  created_at timestamptz not null default now()
);

create table if not exists public.walls (
  id uuid primary key default gen_random_uuid(),
  site_id uuid not null references public.sites(id) on delete cascade,
  name text not null default 'Mur principal',
  columns integer not null default 8,
  rows integer not null default 4,
  depth integer not null default 800,
  created_at timestamptz not null default now()
);

create table if not exists public.lockers (
  id uuid primary key default gen_random_uuid(),
  site_id uuid not null references public.sites(id) on delete cascade,
  wall_id uuid references public.walls(id) on delete set null,
  number text not null,
  status text not null default 'available',
  physical jsonb not null,
  commercial jsonb not null,
  technical jsonb not null,
  visual jsonb not null default '{}'::jsonb,
  current_booking_id bigint references public.bookings(id) on delete set null,
  last_opened_at timestamptz,
  last_closed_at timestamptz,
  occupied_since timestamptz,
  created_at timestamptz not null default now(),
  unique (site_id, number)
);

-- Index
create index if not exists idx_walls_site_id on public.walls (site_id);
create index if not exists idx_lockers_site_id on public.lockers (site_id);
create index if not exists idx_lockers_wall_id on public.lockers (wall_id);

-- Sécurité RLS (service_role backend conserve l'accès complet, anon bloqué par défaut)
alter table public.locker_types enable row level security;
alter table public.sites enable row level security;
alter table public.walls enable row level security;
alter table public.lockers enable row level security;
