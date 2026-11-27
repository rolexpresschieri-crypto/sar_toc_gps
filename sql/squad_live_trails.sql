-- Traccia TRK in registrazione, condivisa agli altri telefoni se peer_visible.
-- Eseguire in Supabase → SQL Editor (dopo schema_v1 / organizations).

create table if not exists squad_live_trails (
  session_id uuid primary key references squad_sessions(id) on delete cascade,
  organization_id uuid not null references organizations(id) on delete cascade,
  is_recording boolean not null default true,
  points jsonb not null default '[]'::jsonb,
  updated_at timestamptz not null default now()
);

create index if not exists squad_live_trails_org_recording_idx
  on squad_live_trails (organization_id, is_recording)
  where is_recording = true;

alter table squad_live_trails enable row level security;

drop policy if exists "gest anon all squad_live_trails" on squad_live_trails;
create policy "gest anon all squad_live_trails"
  on squad_live_trails for all to anon using (true) with check (true);

comment on table squad_live_trails is
  'Buffer TRK live in registrazione (points jsonb). Visibile agli altri solo se la sessione ha peer_visible.';
