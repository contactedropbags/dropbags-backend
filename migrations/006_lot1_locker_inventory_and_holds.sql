-- DropBags LOT 1 — Inventaire casiers persistant, blocages temporaires & anti-chevauchement
-- Migration strictement additive : réutilise les tables des migrations 003 à 005 sans supprimer de données.
-- NE PAS EXÉCUTER en production sans validation préalable sur base de test isolée.

create extension if not exists btree_gist;

-- 1. Colonnes de période et de blocage temporaire sur bookings
alter table public.bookings
  add column if not exists size_code text;

alter table public.bookings
  add column if not exists starts_at timestamptz;

alter table public.bookings
  add column if not exists ends_at timestamptz;

alter table public.bookings
  add column if not exists hold_expires_at timestamptz;

-- 2. Contrainte des statuts autorisés sur lockers (alignée avec les états opérationnels)
do $$
begin
  if not exists (
    select 1
    from pg_constraint
    where conname = 'lockers_status_allowed_check'
      and conrelid = 'public.lockers'::regclass
  ) then
    alter table public.lockers
      add constraint lockers_status_allowed_check
      check (status in ('available', 'reserved', 'occupied', 'open', 'maintenance', 'error', 'offline'));
  end if;
end $$;

-- 3. Contrainte anti-chevauchement de périodes sur un même casier (niveau base de données)
do $$
begin
  if not exists (
    select 1
    from pg_constraint
    where conname = 'bookings_no_overlapping_locker_period'
      and conrelid = 'public.bookings'::regclass
  ) then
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
        and status in ('pending_payment', 'pending', 'confirmed', 'authorized', 'active')
      );
  end if;
end $$;

-- 4. Index de performance pour les disponibilités et l'expiration des blocages
create index if not exists idx_bookings_hold_expires_at
  on public.bookings (hold_expires_at)
  where hold_expires_at is not null and status in ('pending_payment', 'pending');

create index if not exists idx_bookings_locker_period
  on public.bookings (locker_id, starts_at, ends_at)
  where locker_id is not null;

create index if not exists idx_lockers_site_status
  on public.lockers (site_id, status);

-- 5. Libération atomique des blocages temporaires expirés
create or replace function public.release_expired_booking_holds()
returns integer
language plpgsql
as $$
declare
  v_released_count integer := 0;
begin
  with expired as (
    update public.bookings
    set status = 'expired'
    where status in ('pending_payment', 'pending')
      and hold_expires_at is not null
      and hold_expires_at < now()
    returning id, locker_id
  ),
  released_lockers as (
    update public.lockers l
    set
      status = case
        when l.status = 'reserved'
          and not exists (
            select 1
            from public.bookings b
            where b.locker_id = l.id
              and b.id not in (select id from expired)
              and b.status in ('pending_payment', 'pending', 'confirmed', 'authorized', 'active')
              and (b.hold_expires_at is null or b.hold_expires_at >= now())
          )
        then 'available'
        else l.status
      end,
      current_booking_id = case when l.current_booking_id in (select id from expired) then null else l.current_booking_id end
    where l.id in (select locker_id from expired where locker_id is not null)
    returning l.id
  )
  select count(*)::integer into v_released_count from expired;

  return v_released_count;
end;
$$;

-- 6. Attribution transactionnelle d'un casier disponible (FOR UPDATE SKIP LOCKED)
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
  -- Purger d'abord les blocages expirés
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
    and (
      (p_starts_at is null or p_ends_at is null) and l.status = 'available' and l.current_booking_id is null
      or (
        p_starts_at is not null
        and p_ends_at is not null
        -- Évite toute fenêtre de concurrence si un autre appel vient juste de réserver le casier avant son INSERT
        and (
          l.status <> 'reserved'
          or exists (
            select 1
            from public.bookings b_existing
            where b_existing.locker_id = l.id
              and b_existing.status in ('pending_payment', 'pending', 'confirmed', 'authorized', 'active')
          )
        )
        and not exists (
          select 1
          from public.bookings b
          where b.locker_id = l.id
            and b.status in ('pending_payment', 'pending', 'confirmed', 'authorized', 'active')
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

-- 7. Libération sécurisée d'un casier par ID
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
      when l.status in ('maintenance', 'error', 'offline') then l.status
      when exists (
        select 1
        from public.bookings b
        where b.locker_id = l.id
          and (p_booking_id is null or b.id <> p_booking_id)
          and b.status in ('pending_payment', 'pending', 'confirmed', 'authorized', 'active')
          and (b.hold_expires_at is null or b.hold_expires_at >= now())
      ) then l.status
      else 'available'
    end,
    current_booking_id = case
      when p_booking_id is null or l.current_booking_id = p_booking_id then null
      else l.current_booking_id
    end
  where l.id = p_locker_id;

  return found;
end;
$$;
