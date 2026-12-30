-- DropBags LOT 2 — Tarification configurable par site et par taille (fixe ou forfaits 2h/4h/6h/24h),
-- règles de dépassement configurables (tolérance, taux horaire, durée max) et statut unclaimed (> 72h).
-- Migration strictement additive : ne supprime ni n'altère aucune donnée existante.
-- Aucun tarif commercial codé en dur : toute configuration provient du back-office.

create table if not exists public.site_pricing (
  id uuid primary key default gen_random_uuid(),
  site_id uuid not null references public.sites(id) on delete cascade,
  size_code text not null check (size_code in ('S', 'M', 'L', 'XL')),
  enabled boolean not null default true,
  pricing_mode text not null check (pricing_mode in ('fixed', 'packages')),
  currency text not null default 'EUR',
  fixed_price_cents integer null check (fixed_price_cents is null or fixed_price_cents > 0),
  fixed_duration_hours integer null check (fixed_duration_hours is null or fixed_duration_hours > 0),
  package_2h_cents integer null check (package_2h_cents is null or package_2h_cents > 0),
  package_4h_cents integer null check (package_4h_cents is null or package_4h_cents > 0),
  package_6h_cents integer null check (package_6h_cents is null or package_6h_cents > 0),
  package_24h_cents integer null check (package_24h_cents is null or package_24h_cents > 0),
  overtime_grace_minutes integer not null default 10 check (overtime_grace_minutes >= 0),
  overtime_hourly_cents integer null check (overtime_hourly_cents is null or overtime_hourly_cents > 0),
  max_duration_hours integer not null default 72 check (max_duration_hours >= 24),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (site_id, size_code)
);

-- Colonnes additives sur bookings pour figer le montant calculé, la formule et l'historique unclaimed
alter table public.bookings
  add column if not exists formula text;

alter table public.bookings
  add column if not exists amount_cents integer;

alter table public.bookings
  add column if not exists currency text default 'EUR';

alter table public.bookings
  add column if not exists unclaimed_at timestamptz;

alter table public.bookings
  add column if not exists retrieved_by_admin_at timestamptz;

alter table public.bookings
  add column if not exists retrieved_by_admin_email text;

alter table public.bookings
  add column if not exists retrieval_notes text;

-- Étendre les statuts autorisés sur lockers pour inclure 'unclaimed' (casier bloqué jusqu'à retrait admin)
alter table public.lockers
  drop constraint if exists lockers_status_allowed_check;

alter table public.lockers
  add constraint lockers_status_allowed_check
  check (status in ('available', 'reserved', 'occupied', 'open', 'maintenance', 'error', 'offline', 'unclaimed'));

-- Mettre à jour la contrainte anti-chevauchement pour inclure le statut 'unclaimed'
alter table public.bookings
  drop constraint if exists bookings_no_overlapping_locker_period;

alter table public.bookings
  add constraint bookings_no_overlapping_locker_period
  exclude using gist (
    locker_id with =,
    tstzrange(starts_at, ends_at, '[)') with &&
  )
  where (
    locker_id is not null
    and starts_at is not null
    and ends_at is not null
    and status in ('pending_payment', 'pending', 'confirmed', 'authorized', 'active', 'unclaimed')
  );

-- Mettre à jour reserve_available_locker : un casier unclaimed ou avec booking unclaimed est strictement indisponible
create or replace function public.reserve_available_locker(
  p_site_id uuid default null,
  p_size_code text default null,
  p_starts_at timestamptz default null,
  p_ends_at timestamptz default null,
  p_hold_expires_at timestamptz default null,
  p_booking_id bigint default null
)
returns table (
  locker_id uuid,
  locker_number text,
  site_id uuid,
  size_code text
)
language plpgsql
as $$
declare
  v_locker public.lockers%rowtype;
  v_type_id text;
begin
  perform public.release_expired_booking_holds();

  if p_size_code is not null then
    v_type_id := 'type_' || upper(p_size_code);
  end if;

  select l.*
  into v_locker
  from public.lockers l
  where l.status in ('available', 'reserved', 'occupied')
    and (p_site_id is null or l.site_id = p_site_id)
    and coalesce((l.commercial->>'bookable')::boolean, true) = true
    and (
      v_type_id is null
      or (l.commercial->>'typeId') = v_type_id
    )
    -- Jamais réattribuer un casier contenant un bagage non récupéré (unclaimed)
    and not exists (
      select 1
      from public.bookings b_unclaimed
      where b_unclaimed.locker_id = l.id
        and b_unclaimed.status = 'unclaimed'
    )
    and (
      (p_starts_at is null or p_ends_at is null) and l.status = 'available' and l.current_booking_id is null
      or (
        p_starts_at is not null
        and p_ends_at is not null
        and (
          l.status <> 'reserved'
          or exists (
            select 1
            from public.bookings b_existing
            where b_existing.locker_id = l.id
              and b_existing.status in ('pending_payment', 'pending', 'confirmed', 'authorized', 'active', 'unclaimed')
          )
        )
        and not exists (
          select 1
          from public.bookings b
          where b.locker_id = l.id
            and b.status in ('pending_payment', 'pending', 'confirmed', 'authorized', 'active', 'unclaimed')
            and (b.hold_expires_at is null or b.hold_expires_at >= now())
            and b.starts_at is not null
            and b.ends_at is not null
            and tstzrange(b.starts_at, b.ends_at, '[)') && tstzrange(p_starts_at, p_ends_at, '[)')
        )
      )
    )
  order by l.number asc
  for update of l skip locked
  limit 1;

  if not found then
    return;
  end if;

  update public.lockers
  set
    status = case
      when p_hold_expires_at is not null then 'reserved'
      else 'occupied'
    end,
    current_booking_id = coalesce(p_booking_id, current_booking_id)
  where id = v_locker.id;

  return query
  select
    v_locker.id,
    v_locker.number,
    v_locker.site_id,
    replace(coalesce(v_locker.commercial->>'typeId', ''), 'type_', '');
end;
$$;

-- Mettre à jour release_locker_by_id : ne jamais libérer automatiquement un casier unclaimed
create or replace function public.release_locker_by_id(
  p_locker_id uuid,
  p_booking_id bigint default null
)
returns boolean
language plpgsql
as $$
begin
  update public.lockers l
  set
    status = case
      when l.status in ('maintenance', 'error', 'offline', 'unclaimed') then l.status
      when exists (
        select 1
        from public.bookings b
        where b.locker_id = l.id
          and (p_booking_id is null or b.id <> p_booking_id)
          and b.status in ('pending_payment', 'pending', 'confirmed', 'authorized', 'active', 'unclaimed')
          and (b.hold_expires_at is null or b.hold_expires_at >= now())
      ) then l.status
      else 'available'
    end,
    current_booking_id = case
      when l.status = 'unclaimed' then l.current_booking_id
      when p_booking_id is null or l.current_booking_id = p_booking_id then null
      else l.current_booking_id
    end
  where l.id = p_locker_id;

  return found;
end;
$$;

create index if not exists idx_site_pricing_site_id on public.site_pricing (site_id);
create index if not exists idx_site_pricing_site_enabled on public.site_pricing (site_id, enabled);
create index if not exists idx_bookings_unclaimed on public.bookings (status) where status = 'unclaimed';

-- Sécurité RLS (service_role backend conserve l'accès complet, anon bloqué par défaut)
alter table public.site_pricing enable row level security;
