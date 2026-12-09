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

-- Cortex credit ledger, reservations, idempotency, and service-only RPCs.
-- Registered users receive a one-time 500-credit bonus; guests receive 2 credits.
-- 1 credit = 3,000 tokens. All stored amounts have three-decimal precision.

create table if not exists public.cortex_credit_accounts (
  owner_key text primary key,
  owner_type text not null check (owner_type in ('user', 'guest')),
  email text,
  balance numeric(14,3) not null check (balance >= 0),
  held numeric(14,3) not null default 0 check (held >= 0),
  bonus_granted_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint cortex_credit_accounts_owner_key_check check (
    owner_key ~ '^(user|guest):[a-f0-9]{64}$'
    and split_part(owner_key, ':', 1) = owner_type
  ),
  constraint cortex_credit_accounts_held_le_balance check (held <= balance)
);

create table if not exists public.cortex_credit_reservations (
  reservation_key text primary key,
  owner_key text not null references public.cortex_credit_accounts(owner_key) on delete cascade,
  kind text not null check (kind in ('chat', 'image')),
  reserved_amount numeric(14,3) not null check (reserved_amount > 0),
  charged_amount numeric(14,3),
  status text not null default 'reserved' check (status in ('reserved', 'settled', 'released')),
  result jsonb,
  metadata jsonb not null default '{}'::jsonb,
  limited boolean not null default false,
  expires_at timestamptz not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint cortex_credit_reservations_key_check check (length(reservation_key) between 1 and 240),
  constraint cortex_credit_reservations_charged_check check (charged_amount is null or charged_amount >= 0)
);
create index if not exists cortex_credit_reservations_owner_status_idx
  on public.cortex_credit_reservations (owner_key, expires_at)
  where status = 'reserved';

create table if not exists public.cortex_credit_ledger (
  id bigint generated always as identity primary key,
  entry_key text not null unique,
  owner_key text not null references public.cortex_credit_accounts(owner_key) on delete cascade,
  entry_type text not null check (entry_type in ('bonus', 'reserve', 'settle', 'release', 'admin_adjust')),
  amount numeric(14,3) not null check (amount >= 0),
  reservation_key text,
  balance_after numeric(14,3) not null check (balance_after >= 0),
  held_after numeric(14,3) not null check (held_after >= 0),
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);
create index if not exists cortex_credit_ledger_owner_created_idx
  on public.cortex_credit_ledger (owner_key, created_at desc);

alter table public.cortex_credit_accounts enable row level security;
alter table public.cortex_credit_reservations enable row level security;
alter table public.cortex_credit_ledger enable row level security;
revoke all on public.cortex_credit_accounts, public.cortex_credit_reservations, public.cortex_credit_ledger from public, anon, authenticated, service_role;

create or replace function public.cortex_credit_expire_locked(p_owner_key text)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $function$
declare
  r record;
  v_account public.cortex_credit_accounts%rowtype;
begin
  -- Callers lock the parent account first. This keeps all credit operations in one lock order.
  for r in
    select reservation_key, reserved_amount
    from public.cortex_credit_reservations
    where owner_key = p_owner_key
      and status = 'reserved'
      and expires_at <= now()
    for update
  loop
    update public.cortex_credit_reservations
      set status = 'released',
          updated_at = now(),
          metadata = metadata || jsonb_build_object('releaseReason', 'expired')
      where reservation_key = r.reservation_key and status = 'reserved';
    if found then
      update public.cortex_credit_accounts
        set held = greatest(0, held - r.reserved_amount), updated_at = now()
        where owner_key = p_owner_key;
      select * into v_account
        from public.cortex_credit_accounts
        where owner_key = p_owner_key;
      insert into public.cortex_credit_ledger (
        entry_key, owner_key, entry_type, amount, reservation_key,
        balance_after, held_after, metadata
      ) values (
        'expire:' || r.reservation_key,
        p_owner_key,
        'release',
        r.reserved_amount,
        r.reservation_key,
        v_account.balance,
        v_account.held,
        jsonb_build_object('reason', 'expired')
      ) on conflict (entry_key) do nothing;
    end if;
  end loop;
end
$function$;

create or replace function public.cortex_credit_ensure_account(
  p_owner_key text,
  p_owner_type text,
  p_email text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $function$
declare
  v_account public.cortex_credit_accounts%rowtype;
  v_initial numeric(14,3);
  v_inserted integer;
  v_email text;
begin
  if p_owner_type not in ('user', 'guest')
     or p_owner_key !~ '^(user|guest):[a-f0-9]{64}$'
     or split_part(p_owner_key, ':', 1) <> p_owner_type then
    raise exception 'Invalid credit owner.' using errcode = '22023';
  end if;
  v_email := case when p_owner_type = 'user' and p_email is not null
    then lower(btrim(p_email)) else null end;
  if v_email is not null and (length(v_email) = 0 or length(v_email) > 320) then
    raise exception 'Invalid account email.' using errcode = '22023';
  end if;
  v_initial := case when p_owner_type = 'user' then 500.000 else 2.000 end;

  insert into public.cortex_credit_accounts (owner_key, owner_type, email, balance, held, bonus_granted_at)
  values (p_owner_key, p_owner_type, v_email, v_initial, 0, now())
  on conflict (owner_key) do nothing;
  get diagnostics v_inserted = row_count;

  select * into v_account
    from public.cortex_credit_accounts
    where owner_key = p_owner_key
    for update;
  if not found then
    raise exception 'Credit account could not be created.' using errcode = 'P0001';
  end if;
  if v_account.owner_type <> p_owner_type then
    raise exception 'Credit owner type mismatch.' using errcode = '22023';
  end if;

  if v_inserted = 1 then
    insert into public.cortex_credit_ledger (
      entry_key, owner_key, entry_type, amount, balance_after, held_after, metadata
    ) values (
      'bonus:' || p_owner_key,
      p_owner_key,
      'bonus',
      v_initial,
      v_initial,
      0,
      jsonb_build_object('reason', 'one_time_starting_bonus', 'ownerType', p_owner_type)
    ) on conflict (entry_key) do nothing;
  elsif v_email is not null and v_account.email is distinct from v_email then
    update public.cortex_credit_accounts
      set email = v_email, updated_at = now()
      where owner_key = p_owner_key;
  end if;

  perform public.cortex_credit_expire_locked(p_owner_key);
  select * into v_account from public.cortex_credit_accounts where owner_key = p_owner_key;
  return jsonb_build_object(
    'balance', v_account.balance,
    'available', greatest(0, v_account.balance - v_account.held),
    'held', v_account.held,
    'bonusGrantedAt', v_account.bonus_granted_at
  );
end
$function$;

create or replace function public.cortex_credit_get_snapshot(p_owner_key text)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $function$
declare
  v_account public.cortex_credit_accounts%rowtype;
begin
  select * into v_account
    from public.cortex_credit_accounts
    where owner_key = p_owner_key
    for update;
  if not found then
    raise exception 'Credit account not found.' using errcode = 'P0002';
  end if;
  perform public.cortex_credit_expire_locked(p_owner_key);
  select * into v_account from public.cortex_credit_accounts where owner_key = p_owner_key;
  return jsonb_build_object(
    'balance', v_account.balance,
    'available', greatest(0, v_account.balance - v_account.held),
    'held', v_account.held,
    'bonusGrantedAt', v_account.bonus_granted_at
  );
end
$function$;

create or replace function public.cortex_credit_reserve(
  p_owner_key text,
  p_reservation_key text,
  p_kind text,
  p_amount numeric,
  p_expires_seconds integer,
  p_metadata jsonb default '{}'::jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $function$
declare
  v_account public.cortex_credit_accounts%rowtype;
  v_reservation public.cortex_credit_reservations%rowtype;
  v_amount numeric(14,3);
begin
  if p_reservation_key is null or length(p_reservation_key) < 1 or length(p_reservation_key) > 240
     or p_kind not in ('chat', 'image')
     or p_amount is null or p_amount <= 0 or p_amount > 1000000000
     or p_expires_seconds is null or p_expires_seconds < 1 or p_expires_seconds > 10800 then
    raise exception 'Invalid credit reservation.' using errcode = '22023';
  end if;
  v_amount := round(p_amount, 3);
  if v_amount <= 0 then
    raise exception 'Credit reservation must be at least 0.001.' using errcode = '22023';
  end if;

  select * into v_account
    from public.cortex_credit_accounts
    where owner_key = p_owner_key
    for update;
  if not found then
    return jsonb_build_object('ok', false, 'code', 'CREDIT_ACCOUNT_NOT_FOUND');
  end if;
  perform public.cortex_credit_expire_locked(p_owner_key);
  select * into v_account from public.cortex_credit_accounts where owner_key = p_owner_key;

  select * into v_reservation
    from public.cortex_credit_reservations
    where reservation_key = p_reservation_key;
  if found then
    if v_reservation.owner_key <> p_owner_key or v_reservation.kind <> p_kind then
      return jsonb_build_object('ok', false, 'code', 'IDEMPOTENCY_CONFLICT');
    end if;
    return jsonb_build_object(
      'ok', true,
      'existing', true,
      'status', v_reservation.status,
      'reservationKey', v_reservation.reservation_key,
      'reservedAmount', v_reservation.reserved_amount,
      'chargedAmount', v_reservation.charged_amount,
      'result', v_reservation.result,
      'limited', v_reservation.limited,
      'balance', v_account.balance,
      'available', greatest(0, v_account.balance - v_account.held),
      'held', v_account.held
    );
  end if;

  if v_account.balance - v_account.held < v_amount then
    return jsonb_build_object(
      'ok', false,
      'code', 'CREDITS_INSUFFICIENT',
      'balance', v_account.balance,
      'available', greatest(0, v_account.balance - v_account.held),
      'held', v_account.held
    );
  end if;

  insert into public.cortex_credit_reservations (
    reservation_key, owner_key, kind, reserved_amount, status, metadata, expires_at
  ) values (
    p_reservation_key, p_owner_key, p_kind, v_amount, 'reserved', coalesce(p_metadata, '{}'::jsonb),
    now() + make_interval(secs => p_expires_seconds)
  );
  update public.cortex_credit_accounts
    set held = held + v_amount, updated_at = now()
    where owner_key = p_owner_key
    returning * into v_account;
  insert into public.cortex_credit_ledger (
    entry_key, owner_key, entry_type, amount, reservation_key,
    balance_after, held_after, metadata
  ) values (
    'reserve:' || p_reservation_key,
    p_owner_key,
    'reserve',
    v_amount,
    p_reservation_key,
    v_account.balance,
    v_account.held,
    coalesce(p_metadata, '{}'::jsonb)
  ) on conflict (entry_key) do nothing;

  return jsonb_build_object(
    'ok', true,
    'existing', false,
    'status', 'reserved',
    'reservationKey', p_reservation_key,
    'reservedAmount', v_amount,
    'balance', v_account.balance,
    'available', greatest(0, v_account.balance - v_account.held),
    'held', v_account.held
  );
end
$function$;

create or replace function public.cortex_credit_settle(
  p_reservation_key text,
  p_actual_amount numeric,
  p_result jsonb default null,
  p_metadata jsonb default '{}'::jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $function$
declare
  v_owner_key text;
  v_account public.cortex_credit_accounts%rowtype;
  v_reservation public.cortex_credit_reservations%rowtype;
  v_actual numeric(14,3);
  v_charge numeric(14,3);
  v_max_charge numeric(14,3);
  v_new_balance numeric(14,3);
  v_new_held numeric(14,3);
  v_limited boolean;
begin
  if p_reservation_key is null or length(p_reservation_key) < 1 or length(p_reservation_key) > 240
     or p_actual_amount is null or p_actual_amount < 0 or p_actual_amount > 1000000000 then
    raise exception 'Invalid credit settlement.' using errcode = '22023';
  end if;
  v_actual := round(p_actual_amount, 3);

  select owner_key into v_owner_key
    from public.cortex_credit_reservations
    where reservation_key = p_reservation_key;
  if not found then
    return jsonb_build_object('ok', false, 'code', 'RESERVATION_NOT_FOUND');
  end if;
  select * into v_account
    from public.cortex_credit_accounts
    where owner_key = v_owner_key
    for update;
  if not found then
    return jsonb_build_object('ok', false, 'code', 'CREDIT_ACCOUNT_NOT_FOUND');
  end if;
  perform public.cortex_credit_expire_locked(v_owner_key);
  select * into v_account from public.cortex_credit_accounts where owner_key = v_owner_key;
  select * into v_reservation
    from public.cortex_credit_reservations
    where reservation_key = p_reservation_key
    for update;

  if v_reservation.status = 'settled' then
    return jsonb_build_object(
      'ok', true,
      'existing', true,
      'status', 'settled',
      'reservationKey', v_reservation.reservation_key,
      'reservedAmount', v_reservation.reserved_amount,
      'chargedAmount', v_reservation.charged_amount,
      'result', v_reservation.result,
      'limited', v_reservation.limited,
      'balance', v_account.balance,
      'available', greatest(0, v_account.balance - v_account.held),
      'held', v_account.held
    );
  end if;
  if v_reservation.status <> 'reserved' then
    return jsonb_build_object('ok', false, 'code', 'RESERVATION_CLOSED', 'status', v_reservation.status);
  end if;

  -- If measured job usage exceeds the original hold, only spend unheld funds as well;
  -- other concurrent reservations remain protected and balances never become negative.
  v_max_charge := greatest(0, v_account.balance - v_account.held + v_reservation.reserved_amount);
  v_charge := least(v_actual, v_max_charge);
  v_new_balance := v_account.balance - v_charge;
  v_new_held := greatest(0, v_account.held - v_reservation.reserved_amount);
  v_limited := v_charge < v_actual;

  update public.cortex_credit_accounts
    set balance = v_new_balance, held = v_new_held, updated_at = now()
    where owner_key = v_owner_key
    returning * into v_account;
  update public.cortex_credit_reservations
    set status = 'settled',
        charged_amount = v_charge,
        result = coalesce(p_result, result),
        limited = v_limited,
        metadata = metadata || coalesce(p_metadata, '{}'::jsonb) || jsonb_build_object(
          'requestedCharge', v_actual,
          'limited', v_limited
        ),
        updated_at = now()
    where reservation_key = p_reservation_key
    returning * into v_reservation;
  insert into public.cortex_credit_ledger (
    entry_key, owner_key, entry_type, amount, reservation_key,
    balance_after, held_after, metadata
  ) values (
    'settle:' || p_reservation_key,
    v_owner_key,
    'settle',
    v_charge,
    p_reservation_key,
    v_account.balance,
    v_account.held,
    coalesce(p_metadata, '{}'::jsonb) || jsonb_build_object(
      'requestedCharge', v_actual,
      'limited', v_limited
    )
  ) on conflict (entry_key) do nothing;

  return jsonb_build_object(
    'ok', true,
    'existing', false,
    'status', 'settled',
    'reservationKey', v_reservation.reservation_key,
    'reservedAmount', v_reservation.reserved_amount,
    'chargedAmount', v_charge,
    'result', v_reservation.result,
    'limited', v_limited,
    'balance', v_account.balance,
    'available', greatest(0, v_account.balance - v_account.held),
    'held', v_account.held
  );
end
$function$;

create or replace function public.cortex_credit_release(
  p_reservation_key text,
  p_reason text default 'request_failed'
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $function$
declare
  v_owner_key text;
  v_account public.cortex_credit_accounts%rowtype;
  v_reservation public.cortex_credit_reservations%rowtype;
  v_reason text := left(coalesce(nullif(btrim(p_reason), ''), 'request_failed'), 200);
begin
  if p_reservation_key is null or length(p_reservation_key) < 1 or length(p_reservation_key) > 240 then
    raise exception 'Invalid reservation key.' using errcode = '22023';
  end if;
  select owner_key into v_owner_key
    from public.cortex_credit_reservations
    where reservation_key = p_reservation_key;
  if not found then
    return jsonb_build_object('ok', true, 'existing', true, 'status', 'missing');
  end if;
  select * into v_account
    from public.cortex_credit_accounts
    where owner_key = v_owner_key
    for update;
  if not found then
    return jsonb_build_object('ok', false, 'code', 'CREDIT_ACCOUNT_NOT_FOUND');
  end if;
  perform public.cortex_credit_expire_locked(v_owner_key);
  select * into v_account from public.cortex_credit_accounts where owner_key = v_owner_key;
  select * into v_reservation
    from public.cortex_credit_reservations
    where reservation_key = p_reservation_key
    for update;

  if v_reservation.status = 'reserved' then
    update public.cortex_credit_accounts
      set held = greatest(0, held - v_reservation.reserved_amount), updated_at = now()
      where owner_key = v_owner_key
      returning * into v_account;
    update public.cortex_credit_reservations
      set status = 'released',
          metadata = metadata || jsonb_build_object('releaseReason', v_reason),
          updated_at = now()
      where reservation_key = p_reservation_key
      returning * into v_reservation;
    insert into public.cortex_credit_ledger (
      entry_key, owner_key, entry_type, amount, reservation_key,
      balance_after, held_after, metadata
    ) values (
      'release:' || p_reservation_key,
      v_owner_key,
      'release',
      v_reservation.reserved_amount,
      p_reservation_key,
      v_account.balance,
      v_account.held,
      jsonb_build_object('reason', v_reason)
    ) on conflict (entry_key) do nothing;
  end if;

  return jsonb_build_object(
    'ok', true,
    'existing', v_reservation.status <> 'reserved',
    'status', v_reservation.status,
    'reservationKey', v_reservation.reservation_key,
    'reservedAmount', v_reservation.reserved_amount,
    'chargedAmount', v_reservation.charged_amount,
    'balance', v_account.balance,
    'available', greatest(0, v_account.balance - v_account.held),
    'held', v_account.held
  );
end
$function$;

create or replace function public.cortex_credit_admin_adjust(
  p_owner_key text,
  p_amount numeric,
  p_operation_id text,
  p_reason text,
  p_admin_email text
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $function$
declare
  v_account public.cortex_credit_accounts%rowtype;
  v_entry public.cortex_credit_ledger%rowtype;
  v_amount numeric(14,3);
  v_entry_key text;
begin
  if p_owner_key !~ '^user:[a-f0-9]{64}$'
     or p_amount is null or p_amount <= 0 or p_amount > 1000000
     or p_operation_id is null or p_operation_id !~ '^[A-Za-z0-9:_-]{1,200}$'
     or p_admin_email is null or length(btrim(p_admin_email)) = 0 then
    raise exception 'Invalid administrator credit adjustment.' using errcode = '22023';
  end if;
  v_amount := round(p_amount, 3);
  if v_amount <= 0 then
    raise exception 'Credit adjustment must be at least 0.001.' using errcode = '22023';
  end if;
  v_entry_key := 'admin:' || p_operation_id;

  select * into v_account
    from public.cortex_credit_accounts
    where owner_key = p_owner_key
    for update;
  if not found then
    return jsonb_build_object('ok', false, 'code', 'CREDIT_ACCOUNT_NOT_FOUND');
  end if;
  perform public.cortex_credit_expire_locked(p_owner_key);
  select * into v_account from public.cortex_credit_accounts where owner_key = p_owner_key;

  select * into v_entry
    from public.cortex_credit_ledger
    where entry_key = v_entry_key;
  if found then
    if v_entry.owner_key <> p_owner_key or v_entry.amount <> v_amount or v_entry.entry_type <> 'admin_adjust' then
      return jsonb_build_object('ok', false, 'code', 'IDEMPOTENCY_CONFLICT');
    end if;
    return jsonb_build_object(
      'ok', true, 'existing', true,
      'balance', v_account.balance,
      'available', greatest(0, v_account.balance - v_account.held),
      'held', v_account.held
    );
  end if;

  update public.cortex_credit_accounts
    set balance = balance + v_amount, updated_at = now()
    where owner_key = p_owner_key
    returning * into v_account;
  insert into public.cortex_credit_ledger (
    entry_key, owner_key, entry_type, amount, balance_after, held_after, metadata
  ) values (
    v_entry_key,
    p_owner_key,
    'admin_adjust',
    v_amount,
    v_account.balance,
    v_account.held,
    jsonb_build_object(
      'reason', left(coalesce(nullif(btrim(p_reason), ''), 'Administrator credit adjustment'), 500),
      'adminEmail', lower(btrim(p_admin_email)),
      'operationId', p_operation_id
    )
  );

  return jsonb_build_object(
    'ok', true,
    'existing', false,
    'balance', v_account.balance,
    'available', greatest(0, v_account.balance - v_account.held),
    'held', v_account.held
  );
end
$function$;

revoke all on function public.cortex_credit_expire_locked(text) from public, anon, authenticated, service_role;
revoke all on function public.cortex_credit_ensure_account(text, text, text) from public, anon, authenticated;
revoke all on function public.cortex_credit_get_snapshot(text) from public, anon, authenticated;
revoke all on function public.cortex_credit_reserve(text, text, text, numeric, integer, jsonb) from public, anon, authenticated;
revoke all on function public.cortex_credit_settle(text, numeric, jsonb, jsonb) from public, anon, authenticated;
revoke all on function public.cortex_credit_release(text, text) from public, anon, authenticated;
revoke all on function public.cortex_credit_admin_adjust(text, numeric, text, text, text) from public, anon, authenticated;
grant execute on function public.cortex_credit_ensure_account(text, text, text) to service_role;
grant execute on function public.cortex_credit_get_snapshot(text) to service_role;
grant execute on function public.cortex_credit_reserve(text, text, text, numeric, integer, jsonb) to service_role;
grant execute on function public.cortex_credit_settle(text, numeric, jsonb, jsonb) to service_role;
grant execute on function public.cortex_credit_release(text, text) to service_role;
grant execute on function public.cortex_credit_admin_adjust(text, numeric, text, text, text) to service_role;
