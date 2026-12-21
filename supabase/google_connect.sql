-- Google connection storage (server-only: RLS on, no policies, no grants to app roles)
create table if not exists app_settings (key text primary key, value text not null, updated_at timestamptz not null default now());
create table if not exists oauth_states (state text primary key, created_at timestamptz not null default now());
alter table app_settings enable row level security;
alter table oauth_states enable row level security;
revoke all on app_settings, oauth_states from anon, authenticated;
grant all on app_settings, oauth_states to service_role;
