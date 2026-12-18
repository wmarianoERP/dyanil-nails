-- ============================================================================
-- Supabase Schema para D` Yanil Nails
-- Ejecuta este script en Supabase -> SQL Editor para activar el bloqueo real
-- de horarios ocupados en producción.
-- ============================================================================

create table if not exists public.appointments (
  id uuid primary key default gen_random_uuid(),
  booking_code text not null unique,
  service_id text not null,
  service_name text not null,
  duration_minutes integer not null check (duration_minutes > 0 and duration_minutes <= 360),
  appointment_date date not null,
  start_minutes integer not null check (start_minutes >= 480 and start_minutes <= 1200),
  time_label text not null,
  client_name text not null,
  client_phone text not null,
  client_email text not null,
  notes text,
  requires_deposit boolean not null default false,
  deposit_paid boolean not null default false,
  is_sunday_special boolean not null default false,
  status text not null default 'confirmed' check (status in ('confirmed', 'cancelled', 'completed')),
  created_at timestamptz not null default now()
);

-- Índice rápido por fecha y estado
create index if not exists idx_appointments_date_status
  on public.appointments (appointment_date, status);

-- Evita duplicados exactos del mismo inicio y fecha (si no está cancelada)
create unique index if not exists uq_appointments_active_slot
  on public.appointments (appointment_date, start_minutes)
  where (status <> 'cancelled');

-- Validación de solapamiento de intervalos a nivel de base de datos
create or replace function public.prevent_overlapping_appointments()
returns trigger
language plpgsql
as $$
begin
  if new.status <> 'cancelled' then
    if exists (
      select 1
      from public.appointments a
      where a.appointment_date = new.appointment_date
        and a.status <> 'cancelled'
        and a.id <> coalesce(new.id, '00000000-0000-0000-0000-000000000000'::uuid)
        and new.start_minutes < (a.start_minutes + a.duration_minutes)
        and (new.start_minutes + new.duration_minutes) > a.start_minutes
    ) then
      raise exception 'SLOT_TAKEN' using errcode = '23505';
    end if;
  end if;
  return new;
end;
$$;

drop trigger if exists trg_prevent_overlapping_appointments on public.appointments;
create trigger trg_prevent_overlapping_appointments
before insert or update on public.appointments
for each row execute function public.prevent_overlapping_appointments();

-- Seguridad Row Level Security (RLS) y protección de datos personales (PII)
alter table public.appointments enable row level security;

-- Restringir lectura pública SOLO a columnas de disponibilidad (sin exponer nombre/teléfono/correo)
revoke select on public.appointments from anon;
grant select (appointment_date, start_minutes, duration_minutes, status) on public.appointments to anon;
grant insert on public.appointments to anon;

-- Política 1: La PWA pública puede insertar nuevas citas (forzando estado confirmado y depósito sin pagar)
drop policy if exists "public_insert_appointments" on public.appointments;
create policy "public_insert_appointments"
  on public.appointments
  for insert
  to anon
  with check (status = 'confirmed' and deposit_paid = false);

-- Política 2: Permitir lectura de horarios ocupados (solo las 4 columnas autorizadas arriba)
drop policy if exists "public_read_slots" on public.appointments;
create policy "public_read_slots"
  on public.appointments
  for select
  to anon
  using (status <> 'cancelled');

-- Política 3: Acceso completo SOLO para la administradora autorizada en admin.html
-- IMPORTANTE: Deshabilita el registro público (Enable Sign Ups = OFF) en Supabase Auth
-- y asigna app_metadata.role = 'admin' a tu usuario administrador, o reemplaza el correo abajo.
grant select, insert, update, delete on public.appointments to authenticated;

drop policy if exists "admin_full_access" on public.appointments;
create policy "admin_full_access"
  on public.appointments
  for all
  to authenticated
  using (
    coalesce(auth.jwt() -> 'app_metadata' ->> 'role', '') = 'admin'
  )
  with check (
    coalesce(auth.jwt() -> 'app_metadata' ->> 'role', '') = 'admin'
  );
