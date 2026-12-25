-- Nazar app state on Neon Postgres (ADR 0002). Events are NOT stored here (Tinybird holds them).
-- Auth tables (user, session, account, verification, organization, member, invitation) are
-- created by Better Auth in apps/web; org ids below are Better Auth organization ids.
--
-- Tenant isolation, two layers:
--   1. Every query in packages/stores filters by org_id.
--   2. Row-level security: the app connects as role nazar_app and sets app.org_id per
--      transaction (packages/stores withOrg). Rows of other orgs are invisible.
-- Migrations are applied manually: psql "$DATABASE_URL" -f db/schema.sql (idempotent).

create table if not exists org_settings (
  org_id            text primary key,
  region            text not null default 'in' check (region in ('in', 'eu', 'us')),
  plan              text not null default 'free' check (plan in ('free', 'starter', 'growth', 'business', 'enterprise')),
  ai_enabled        boolean not null default false,          -- ADR 0004: opt-in
  ai_monthly_cap_inr integer not null default 500,
  ai_spend_inr_month numeric(12, 2) not null default 0,
  ai_spend_month    text not null default to_char(now(), 'YYYY-MM'),
  created_at        timestamptz not null default now()
);

create table if not exists projects (
  id          text primary key,                               -- p_xxxxxxxx
  org_id      text not null,
  name        text not null check (length(name) between 1 and 80),
  platform    text not null default 'other',
  created_at  timestamptz not null default now()
);
create index if not exists projects_org on projects (org_id);

create table if not exists project_keys (
  public_key         text primary key,                        -- nz_pub_<random>, safe to ship in apps
  org_id             text not null,
  project_id         text not null references projects (id) on delete cascade,
  active             boolean not null default true,
  allowed_origins    text[] not null default '{}',
  allowed_bundle_ids text[] not null default '{}',
  retention_days     integer not null default 30 check (retention_days between 1 and 400),
  created_at         timestamptz not null default now()
);
create index if not exists project_keys_project on project_keys (project_id);

create table if not exists issues (
  id                  uuid primary key default gen_random_uuid(),
  org_id              text not null,
  project_id          text not null references projects (id) on delete cascade,
  fingerprint         text not null,
  short_id            text not null,                          -- e.g. CUST-4Q1, shown in UI
  type                text not null default 'error',
  title               text not null,
  culprit             text not null default '',
  level               text not null default 'error' check (level in ('fatal', 'error', 'warning', 'info')),
  platform            text not null default 'other',
  status              text not null default 'unresolved' check (status in ('unresolved', 'resolved', 'ignored')),
  first_seen          timestamptz not null,
  last_seen           timestamptz not null,
  first_release       text not null default '',
  last_release        text not null default '',
  resolved_in_release text,
  resolved_at         timestamptz,
  resolved_by         text,
  regressed_at        timestamptz,
  assignee_id         text,
  merged_into         uuid references issues (id),
  ai_summary          jsonb,                                  -- {text, citations, traceId}
  created_at          timestamptz not null default now(),
  unique (project_id, fingerprint)
);
create index if not exists issues_org_status on issues (org_id, status, last_seen desc);

create table if not exists issue_comments (
  id         uuid primary key default gen_random_uuid(),
  org_id     text not null,
  issue_id   uuid not null references issues (id) on delete cascade,
  author_id  text not null,
  body       text not null check (length(body) <= 10000),
  created_at timestamptz not null default now()
);

create table if not exists releases (
  id          uuid primary key default gen_random_uuid(),
  org_id      text not null,
  project_id  text not null references projects (id) on delete cascade,
  version     text not null,
  bundle      text not null default '',
  channel     text not null default '',
  created_at  timestamptz not null default now(),
  unique (project_id, version, bundle)
);

create table if not exists debug_files (
  id          uuid primary key default gen_random_uuid(),
  org_id      text not null,
  project_id  text not null references projects (id) on delete cascade,
  release     text not null,                                  -- version or OTA bundle id
  name        text not null,                                  -- e.g. index.android.bundle.map
  blob_key    text not null,
  size_bytes  integer not null,
  created_at  timestamptz not null default now(),
  unique (project_id, release, name)
);

create table if not exists alert_channels (
  id          uuid primary key default gen_random_uuid(),
  org_id      text not null,
  kind        text not null check (kind in ('slack', 'discord', 'telegram', 'email', 'webhook')),
  name        text not null,
  config_enc  text not null,                                  -- AES-GCM encrypted JSON (webhook URL, chat id…)
  created_at  timestamptz not null default now()
);

create table if not exists alert_rules (
  id          uuid primary key default gen_random_uuid(),
  org_id      text not null,
  name        text not null,
  trigger     text not null check (trigger in ('new_issue', 'regression', 'uptime_down')),
  min_level   text not null default 'error',
  project_ids text[] not null default '{}',                   -- empty = all projects
  channel_ids uuid[] not null default '{}',
  enabled     boolean not null default true,
  created_at  timestamptz not null default now()
);

create table if not exists api_tokens (
  id           uuid primary key default gen_random_uuid(),
  org_id       text not null,
  user_id      text not null,
  name         text not null,
  token_hash   text not null unique,                          -- sha256 hex of nz_tok_<random>
  scopes       text[] not null,                               -- issues:read, releases:read, metrics:read, debug-files:write
  last_used_at timestamptz,
  expires_at   timestamptz,
  revoked_at   timestamptz,
  created_at   timestamptz not null default now()
);

create table if not exists mcp_connections (                  -- customer MCP servers Ask Nazar may call
  id            uuid primary key default gen_random_uuid(),
  org_id        text not null,
  user_id       text not null,
  name          text not null,
  url           text not null check (url like 'https://%'),
  token_enc     text,                                         -- AES-GCM encrypted bearer token
  allowed_tools text[] not null default '{}',                 -- empty = all read-only tools the server lists
  enabled       boolean not null default true,
  created_at    timestamptz not null default now()
);

create table if not exists ai_traces (
  id          uuid primary key default gen_random_uuid(),
  org_id      text not null,
  user_id     text,
  kind        text not null check (kind in ('ask', 'triage')),
  question    text not null,
  answer      text,
  steps       jsonb not null default '[]',                    -- [{tool, server, input, outputDigest, ms}]
  citations   jsonb not null default '[]',
  model       text not null,
  input_tokens  integer not null default 0,
  output_tokens integer not null default 0,
  cost_inr    numeric(12, 4) not null default 0,
  created_at  timestamptz not null default now()
);
create index if not exists ai_traces_org on ai_traces (org_id, created_at desc);

create table if not exists uptime_monitors (
  id            uuid primary key default gen_random_uuid(),
  org_id        text not null,
  name          text not null,
  url           text not null check (url like 'https://%'),
  expect_status integer not null default 200,
  keyword       text,
  enabled       boolean not null default true,
  last_status   text not null default 'unknown' check (last_status in ('up', 'down', 'unknown')),
  last_checked  timestamptz,
  fail_streak   integer not null default 0,
  created_at    timestamptz not null default now()
);

create table if not exists audit_log (
  id        bigint generated always as identity primary key,
  org_id    text not null,
  actor_id  text not null,
  action    text not null,
  target    text not null default '',
  meta      jsonb not null default '{}',
  at        timestamptz not null default now()
);
create index if not exists audit_org on audit_log (org_id, at desc);

-- Append-only audit log.
create or replace function audit_log_immutable() returns trigger language plpgsql as $$
begin raise exception 'audit_log is append-only'; end $$;
drop trigger if exists audit_log_no_change on audit_log;
create trigger audit_log_no_change before update or delete on audit_log for each row execute function audit_log_immutable();

-- ---- Event storage in Postgres ("Vercel + Neon" mode, ADR 0006) ----
-- Used when Tinybird is not configured. Same columns as tinybird/datasources/events_v1.
create table if not exists events (
  id             bigint generated always as identity primary key,
  org_id         text not null,
  project_id     text not null,
  event_id       text not null,
  fingerprint    text not null,
  fp_method      text not null default '',
  type           text not null default '',
  level          text not null default 'error',
  ts             timestamptz not null,
  received_at    timestamptz not null default now(),
  platform       text not null default '',
  environment    text not null default '',
  release        text not null default '',
  bundle         text not null default '',
  exception_type text not null default '',
  message        text not null default '',
  user_id        text not null default '',
  screen         text not null default '',
  count          integer not null default 1,
  retention_days integer not null default 30,
  payload        jsonb not null default '{}'
);
create index if not exists events_org_fp_ts on events (org_id, fingerprint, ts desc);
create index if not exists events_org_ts on events (org_id, ts desc);
create index if not exists events_org_event on events (org_id, event_id);

create table if not exists uptime_checks (
  id         bigint generated always as identity primary key,
  org_id     text not null,
  monitor_id text not null,
  ts         timestamptz not null,
  ok         smallint not null,
  status     integer not null default 0,
  ms         integer not null default 0
);
create index if not exists uptime_checks_org_ts on uptime_checks (org_id, ts desc);

-- Uploaded files (source maps) when R2 is not configured. Keys are server-generated and
-- start with the org id; only the server reads or writes this table.
create table if not exists blobs (
  key          text primary key,
  content_type text not null default 'application/octet-stream',
  data         bytea not null,
  created_at   timestamptz not null default now()
);

-- Row-level security for every org-scoped table.
do $$
declare t text;
begin
  foreach t in array array['org_settings','projects','project_keys','issues','issue_comments','releases','debug_files',
                           'alert_channels','alert_rules','api_tokens','mcp_connections','ai_traces','uptime_monitors','audit_log',
                           'events','uptime_checks']
  loop
    execute format('alter table %I enable row level security', t);
    execute format('drop policy if exists tenant on %I', t);
    execute format($p$create policy tenant on %I using (org_id = current_setting('app.org_id', true))
                   with check (org_id = current_setting('app.org_id', true))$p$, t);
  end loop;
end $$;

-- Ingest and job workers need cross-org lookups by public key or token hash (before the org is
-- known). They use these SECURITY DEFINER functions instead of bypassing RLS wholesale.
create or replace function lookup_project_key(p_key text)
returns table (public_key text, org_id text, project_id text, active boolean, allowed_origins text[],
               allowed_bundle_ids text[], retention_days integer)
language sql security definer set search_path = public stable as $$
  select public_key, org_id, project_id, active, allowed_origins, allowed_bundle_ids, retention_days
  from project_keys where public_key = p_key
$$;

create or replace function lookup_api_token(p_hash text)
returns table (id uuid, org_id text, user_id text, scopes text[])
language sql security definer set search_path = public stable as $$
  select id, org_id, user_id, scopes from api_tokens
  where token_hash = p_hash and revoked_at is null and (expires_at is null or expires_at > now())
$$;

create or replace function list_enabled_uptime_monitors()
returns setof uptime_monitors
language sql security definer set search_path = public stable as $$
  select * from uptime_monitors where enabled
$$;

-- Daily retention purge across all orgs (cron runs before any org is known).
create or replace function purge_expired_events()
returns table (events_deleted bigint, checks_deleted bigint)
language plpgsql security definer set search_path = public as $$
declare e bigint; c bigint;
begin
  delete from events where ts < now() - make_interval(days => retention_days);
  get diagnostics e = row_count;
  delete from uptime_checks where ts < now() - interval '90 days';
  get diagnostics c = row_count;
  return query select e, c;
end $$;

-- SECURITY DEFINER functions: callable only by roles granted below (not PUBLIC, the default).
revoke execute on function lookup_project_key(text), lookup_api_token(text), list_enabled_uptime_monitors(), purge_expired_events() from public;

-- App role (create once by hand with a password; RLS applies to it, not to the owner):
--   create role nazar_app login password '...';
--   grant usage on schema public to nazar_app;
--   grant select, insert, update, delete on all tables in schema public to nazar_app;
--   revoke update, delete on audit_log from nazar_app;
--   grant execute on function lookup_project_key(text), lookup_api_token(text), list_enabled_uptime_monitors(), purge_expired_events() to nazar_app;
