create table if not exists public.access_device_employee_map (
  employee_no text primary key check (length(employee_no) between 1 and 32),
  employee_id uuid not null unique references public.profiles(id) on delete cascade,
  created_at timestamptz not null default now()
);
alter table public.access_device_employee_map enable row level security;
drop policy if exists access_device_employee_map_manager_all on public.access_device_employee_map;
create policy access_device_employee_map_manager_all
on public.access_device_employee_map for all to authenticated
using ((select public.is_hours_manager()))
with check ((select public.is_hours_manager()));

create table if not exists public.access_device_events (
  id bigint generated always as identity primary key,
  device_id text not null,
  event_id text not null,
  employee_no text,
  employee_id uuid references public.profiles(id) on delete set null,
  attendance_status text,
  event_time timestamptz,
  result text not null,
  details jsonb not null default '{}'::jsonb,
  received_at timestamptz not null default now(),
  unique (device_id, event_id)
);
alter table public.access_device_events enable row level security;
drop policy if exists access_device_events_manager_read on public.access_device_events;
create policy access_device_events_manager_read
on public.access_device_events for select to authenticated
using ((select public.is_hours_manager()));