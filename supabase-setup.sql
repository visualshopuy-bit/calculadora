create extension if not exists "pgcrypto";

create table if not exists public.items (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  name text not null,
  provider text default '',
  cost numeric not null default 0,
  qty integer not null default 1,
  freight numeric not null default 0,
  note text default '',
  assembly boolean not null default true,
  final_price numeric not null default 0,
  final_mode text not null default 'GETNET',
  status text not null default 'pending',
  constraint items_status_check check (status in ('pending', 'done', 'draft')),
  constraint items_final_mode_check check (final_mode in ('GETNET', 'MP', 'SHOPIFY'))
);

create or replace function public.set_updated_at()
returns trigger
language plpgsql
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

drop trigger if exists items_set_updated_at on public.items;
create trigger items_set_updated_at
before update on public.items
for each row
execute function public.set_updated_at();

alter table public.items enable row level security;

drop policy if exists "Usuarios autenticados pueden leer items" on public.items;
create policy "Usuarios autenticados pueden leer items"
on public.items
for select
to authenticated
using (true);

drop policy if exists "Usuarios autenticados pueden crear items" on public.items;
create policy "Usuarios autenticados pueden crear items"
on public.items
for insert
to authenticated
with check (true);

drop policy if exists "Usuarios autenticados pueden editar items" on public.items;
create policy "Usuarios autenticados pueden editar items"
on public.items
for update
to authenticated
using (true)
with check (true);

drop policy if exists "Usuarios autenticados pueden eliminar items" on public.items;
create policy "Usuarios autenticados pueden eliminar items"
on public.items
for delete
to authenticated
using (true);
