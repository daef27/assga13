create table if not exists public.assga_app_state (
  id integer primary key check (id = 1),
  revision integer not null default 0 check (revision >= 0),
  data jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now()
);

insert into public.assga_app_state (id, revision, data)
values (1, 0, '{}'::jsonb)
on conflict (id) do nothing;

alter table public.assga_app_state enable row level security;

revoke all on public.assga_app_state from anon, authenticated;
grant select on public.assga_app_state to service_role;

create or replace function public.save_assga_app_state(
  p_expected_revision integer,
  p_next_data jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  current_revision integer;
begin
  select state.revision
    into current_revision
    from public.assga_app_state as state
    where state.id = 1
    for update;

  if not found then
    raise exception 'ASSGA state row is missing; apply the cloud-store migration';
  end if;

  if current_revision <> p_expected_revision then
    raise exception 'ASSGA state conflict: expected revision %, current revision %',
      p_expected_revision, current_revision;
  end if;

  if p_next_data is null or jsonb_typeof(p_next_data) <> 'object' then
    raise exception 'ASSGA state must be a JSON object';
  end if;

  update public.assga_app_state
    set data = p_next_data,
        revision = current_revision + 1,
        updated_at = now()
    where id = 1;

  return jsonb_build_object('revision', current_revision + 1);
end;
$$;

revoke all on function public.save_assga_app_state(integer, jsonb) from public, anon, authenticated;
grant execute on function public.save_assga_app_state(integer, jsonb) to service_role;

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'assga-uploads',
  'assga-uploads',
  true,
  5242880,
  array['image/jpeg', 'image/png', 'image/webp', 'image/gif']
)
on conflict (id) do update
  set public = excluded.public,
      file_size_limit = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;
