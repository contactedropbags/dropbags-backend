-- DropBags Lot 3 — Supervision, Matériel, Incidents, Maintenance, Notifications & Configuration
-- Migration strictement additive.

create table if not exists public.equipment (
  id uuid primary key default gen_random_uuid(),
  site_id uuid not null references public.sites(id) on delete cascade,
  category text not null default 'controller',
  name text not null,
  vendor text not null default '',
  model text not null default '',
  serial text not null default '',
  firmware text not null default '',
  ip text not null default '',
  status text not null default 'ok',
  installed_at timestamptz not null default now(),
  last_maintenance_at timestamptz not null default now()
);

create table if not exists public.incidents (
  id uuid primary key default gen_random_uuid(),
  site_id uuid not null references public.sites(id) on delete cascade,
  locker_id uuid references public.lockers(id) on delete set null,
  title text not null,
  category text not null default 'hardware',
  severity text not null default 'medium',
  status text not null default 'open',
  assignee text,
  created_at timestamptz not null default now()
);

create table if not exists public.maintenance_tasks (
  id uuid primary key default gen_random_uuid(),
  site_id uuid not null references public.sites(id) on delete cascade,
  locker_id uuid references public.lockers(id) on delete set null,
  type text not null default 'corrective',
  title text not null,
  technician text not null default '',
  scheduled_at timestamptz not null default now(),
  status text not null default 'planned',
  cost numeric not null default 0,
  parts jsonb not null default '[]'::jsonb,
  created_at timestamptz not null default now()
);

create table if not exists public.activity_events (
  id uuid primary key default gen_random_uuid(),
  at timestamptz not null default now(),
  actor text not null,
  actor_role text not null default 'admin',
  action text not null,
  site_id uuid references public.sites(id) on delete set null,
  locker_id uuid references public.lockers(id) on delete set null,
  result text not null default 'success',
  details text
);

create table if not exists public.notification_rules (
  id uuid primary key default gen_random_uuid(),
  event text not null,
  channels jsonb not null default '{"dashboard":true,"email":false,"sms":false,"webhook":false}'::jsonb,
  severity text not null default 'medium',
  enabled boolean not null default true,
  created_at timestamptz not null default now()
);

create table if not exists public.site_templates (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  description text not null default '',
  locker_count integer not null default 0,
  composition jsonb not null default '[]'::jsonb,
  created_at timestamptz not null default now()
);

create table if not exists public.platform_config (
  id text primary key default 'default',
  brand_name text not null default 'DropBags',
  currency text not null default 'EUR',
  vat_rate numeric not null default 20,
  locale text not null default 'fr-FR',
  support_email text not null default '',
  api_base_url text not null default '',
  realtime_url text not null default '',
  mode text not null default 'simple',
  updated_at timestamptz not null default now()
);

insert into public.platform_config (id) values ('default') on conflict (id) do nothing;

-- Index
create index if not exists idx_equipment_site_id on public.equipment (site_id);
create index if not exists idx_incidents_site_status on public.incidents (site_id, status);
create index if not exists idx_maintenance_site_id on public.maintenance_tasks (site_id);
create index if not exists idx_activity_events_at on public.activity_events (at desc);

-- Sécurité RLS (service_role backend conserve l'accès complet, anon bloqué par défaut)
alter table public.equipment enable row level security;
alter table public.incidents enable row level security;
alter table public.maintenance_tasks enable row level security;
alter table public.activity_events enable row level security;
alter table public.notification_rules enable row level security;
alter table public.site_templates enable row level security;
alter table public.platform_config enable row level security;
