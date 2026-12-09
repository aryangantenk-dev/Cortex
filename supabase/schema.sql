-- Supabase schema for the Cortex background chat jobs.
-- Reconstructed from the live database on 2026-12-08.
create extension if not exists pg_cron;
create extension if not exists pg_net;

create table if not exists public.cortex_chat_jobs (
  id uuid primary key default gen_random_uuid(),
  access_token_hash text not null,
  model text not null,
  status text not null default 'queued',
  status_note text,
  content text not null default '',
  reasoning text not null default '',
  thinking_duration_ms integer not null default 0,
  tool_calls jsonb,
  tool_executions jsonb,
  usage jsonb,
  finish_reason text,
  error text,
  error_code text,
  retry_count integer not null default 0,
  cancel_requested boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  expires_at timestamptz not null default (now() + interval '3 hours'),
  payload jsonb,
  checkpoint jsonb,
  generated_images jsonb not null default '[]'::jsonb,
  image_gen jsonb,
  heartbeat_at timestamptz not null default now(),
  worker_id text,
  attempts integer not null default 0,
  constraint cortex_chat_jobs_status_check check (status = any (array['queued','running','awaiting_tools','completed','error','cancelled']))
);
create index if not exists cortex_chat_jobs_expires_at_idx on public.cortex_chat_jobs (expires_at);
create index if not exists cortex_chat_jobs_active_idx on public.cortex_chat_jobs (heartbeat_at) where (status = any (array['queued','running']));
-- Row Level Security on, no policies: only the service role (the server) can read or write.
alter table public.cortex_chat_jobs enable row level security;

create table if not exists public.cortex_internal (
  key text primary key,
  value text not null,
  created_at timestamptz not null default now()
);
alter table public.cortex_internal enable row level security;
-- One row is needed: insert into public.cortex_internal (key, value) values ('sweep_key', '<long random string>');

create or replace function public.cortex_sweep_jobs()
 returns void
 language plpgsql
 security definer
 set search_path to 'public', 'extensions'
as $function$
declare k text;
begin
  delete from public.cortex_chat_jobs where expires_at < now();
  if exists (select 1 from public.cortex_chat_jobs where status in ('queued','running') and heartbeat_at < now() - interval '45 seconds' and updated_at < now() - interval '45 seconds' and expires_at > now()) then
    select value into k from public.cortex_internal where key = 'sweep_key';
    if k is not null then
      perform net.http_post(url := 'https://www.askcortex.cyou/api/chat/jobs/sweep', headers := jsonb_build_object('Content-Type', 'application/json', 'x-sweep-key', k), body := '{}'::jsonb, timeout_milliseconds := 10000);
    end if;
  end if;
end
$function$;
revoke all on function public.cortex_sweep_jobs() from public, anon, authenticated;

-- Run the sweeper every 30 seconds (change the URL above to your own domain first).
select cron.schedule('cortex-sweep-jobs', '30 seconds', 'select public.cortex_sweep_jobs()');
