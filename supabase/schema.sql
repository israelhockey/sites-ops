-- Lead sites operations dashboard: schema
create extension if not exists pg_cron;
create extension if not exists pg_net;

create table if not exists renters (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  company text,
  email text,
  phone text,
  monthly_price numeric,
  active boolean not null default true,
  notes text,
  created_at timestamptz not null default now()
);

create table if not exists sites (
  id uuid primary key default gen_random_uuid(),
  domain text not null unique,
  name text,
  kind text not null default 'owned' check (kind in ('owned','client')),
  niche text,
  city text,
  state text,
  status text not null default 'live' check (status in ('research','building','live','paused')),
  phone text,
  gsc_property text,          -- e.g. sc-domain:example.com
  ga4_property text,          -- numeric GA4 property id
  bing_site text,             -- e.g. https://www.example.com/
  renter_id uuid references renters(id) on delete set null,
  lead_cc text,               -- always copy leads here (owner)
  launched_on date,
  notes text,
  created_at timestamptz not null default now()
);

create table if not exists rentals (
  id uuid primary key default gen_random_uuid(),
  site_id uuid not null references sites(id) on delete cascade,
  renter_id uuid not null references renters(id) on delete cascade,
  started_on date not null default current_date,
  ended_on date,
  monthly_price numeric
);

create table if not exists leads (
  id uuid primary key default gen_random_uuid(),
  site_id uuid references sites(id) on delete set null,
  created_at timestamptz not null default now(),
  source text not null default 'form' check (source in ('form','call','email','other')),
  name text, phone text, email text, zip text, issue text, page text,
  status text not null default 'new' check (status in ('new','sent','contacted','booked','lost','spam')),
  forwarded_to text,
  forwarded_at timestamptz,
  value numeric,
  notes text,
  raw jsonb
);
create index if not exists leads_site_created on leads(site_id, created_at desc);

create table if not exists gsc_daily (
  site_id uuid references sites(id) on delete cascade,
  date date, clicks int, impressions int, ctr numeric, position numeric,
  primary key (site_id, date)
);
create table if not exists gsc_queries (
  site_id uuid references sites(id) on delete cascade,
  date date, query text, clicks int, impressions int, position numeric,
  primary key (site_id, date, query)
);
create table if not exists gsc_pages (
  site_id uuid references sites(id) on delete cascade,
  date date, page text, clicks int, impressions int, position numeric,
  primary key (site_id, date, page)
);
create table if not exists ga_daily (
  site_id uuid references sites(id) on delete cascade,
  date date, users int, sessions int, key_events numeric,
  primary key (site_id, date)
);
create table if not exists bing_daily (
  site_id uuid references sites(id) on delete cascade,
  date date, clicks int, impressions int, position numeric,
  primary key (site_id, date)
);
create table if not exists checks (
  id bigint generated always as identity primary key,
  site_id uuid references sites(id) on delete cascade,
  checked_at timestamptz not null default now(),
  up boolean, status_code int, ms int, ssl_days_left int, note text
);
create index if not exists checks_site_time on checks(site_id, checked_at desc);

create table if not exists launch_steps (
  site_id uuid references sites(id) on delete cascade,
  step text not null,
  sort int not null default 0,
  done boolean not null default false,
  done_at timestamptz,
  note text,
  primary key (site_id, step)
);

create table if not exists activity (
  id bigint generated always as identity primary key,
  site_id uuid references sites(id) on delete cascade,
  at timestamptz not null default now(),
  note text not null
);

create table if not exists sync_runs (
  id bigint generated always as identity primary key,
  started_at timestamptz not null default now(),
  finished_at timestamptz,
  summary jsonb
);

create table if not exists niches (
  id uuid primary key default gen_random_uuid(),
  city text not null, niche text not null,
  keyword text, monthly_searches int, cpc numeric, competition text,
  avg_job_value numeric, serp_notes text, score numeric, status text default 'idea',
  notes text, created_at timestamptz not null default now()
);

-- Default launch checklist, added to every new site
create or replace function add_launch_steps() returns trigger language plpgsql as $$
begin
  insert into launch_steps(site_id, step, sort) values
   (new.id,'Domain bought and DNS pointed',1),
   (new.id,'Hosting live with HTTPS',2),
   (new.id,'Email forwarding (info@) working',3),
   (new.id,'Phone number on site and answering',4),
   (new.id,'Lead form connected to dashboard and tested',5),
   (new.id,'Google Analytics + lead/call key events',6),
   (new.id,'Search Console verified + sitemap submitted',7),
   (new.id,'Dashboard access added (Search Console + Analytics)',8),
   (new.id,'Bing imported + sitemap + URLs submitted',9),
   (new.id,'IndexNow key installed',10),
   (new.id,'Google indexing requested for key pages',11),
   (new.id,'Link preview, favicon, schema checked',12),
   (new.id,'Mobile check passed',13),
   (new.id,'Google Business Profile (when address exists)',14),
   (new.id,'Listings: Bing Places, Apple, Yelp, BBB',15),
   (new.id,'First local links / outreach',16)
  on conflict do nothing;
  return new;
end $$;
drop trigger if exists sites_launch_steps on sites;
create trigger sites_launch_steps after insert on sites for each row execute function add_launch_steps();

-- Overview: one row per site
create or replace view site_overview with (security_invoker = on) as
select s.*,
  r.name as renter_name, r.email as renter_email, r.phone as renter_phone,
  (select coalesce(sum(clicks),0) from gsc_daily g where g.site_id=s.id and g.date > current_date-8) as clicks_7d,
  (select coalesce(sum(impressions),0) from gsc_daily g where g.site_id=s.id and g.date > current_date-8) as impr_7d,
  (select coalesce(sum(clicks),0) from gsc_daily g where g.site_id=s.id and g.date > current_date-29) as clicks_28d,
  (select coalesce(sum(impressions),0) from gsc_daily g where g.site_id=s.id and g.date > current_date-29) as impr_28d,
  (select round(sum(position*impressions)/nullif(sum(impressions),0),1) from gsc_daily g where g.site_id=s.id and g.date > current_date-8) as pos_7d,
  (select round(sum(position*impressions)/nullif(sum(impressions),0),1) from gsc_daily g where g.site_id=s.id and g.date between current_date-15 and current_date-8) as pos_prev_7d,
  (select coalesce(sum(users),0) from ga_daily a where a.site_id=s.id and a.date > current_date-29) as users_28d,
  (select count(*) from leads l where l.site_id=s.id and l.created_at > now()-interval '28 days' and l.status<>'spam') as leads_28d,
  (select count(*) from leads l where l.site_id=s.id and l.status='new') as leads_new,
  (select up from checks c where c.site_id=s.id order by checked_at desc limit 1) as last_up,
  (select ssl_days_left from checks c where c.site_id=s.id order by checked_at desc limit 1) as ssl_days_left,
  (select count(*) filter (where done) || '/' || count(*) from launch_steps ls where ls.site_id=s.id) as launch_progress
from sites s left join renters r on r.id=s.renter_id;

-- Row level security: only signed-in team members can read or change anything
do $$ declare t text; begin
  foreach t in array array['renters','sites','rentals','leads','gsc_daily','gsc_queries','gsc_pages','ga_daily','bing_daily','checks','launch_steps','activity','sync_runs','niches'] loop
    execute format('alter table %I enable row level security', t);
    execute format('drop policy if exists team_all on %I', t);
    execute format('create policy team_all on %I for all to authenticated using (true) with check (true)', t);
  end loop;
end $$;

-- Starting sites
insert into sites(domain,name,kind,niche,city,state,status,phone,gsc_property,ga4_property,bing_site,lead_cc,launched_on) values
 ('burlesonfoundationexperts.com','Burleson Foundation Experts','owned','Foundation repair','Burleson','TX','live','(469) 779-9037','sc-domain:burlesonfoundationexperts.com','570942595','https://www.burlesonfoundationexperts.com/','israelhockey2021@gmail.com','2026-12-14'),
 ('anjlocksmith.com','ANJ Locksmith','client','Locksmith','Brooklyn','NY','live',null,'sc-domain:anjlocksmith.com',null,'https://anjlocksmith.com/','israelhockey2021@gmail.com',null),
 ('telavivnearme.com','Tel Aviv Near Me','owned','Local guide','Tel Aviv','IL','live',null,null,null,'https://telavivnearme.com/','israelhockey2021@gmail.com',null),
 ('israelminibus.com','Israel Minibus','owned','Minibus rental','Israel','IL','live',null,null,null,null,'israelhockey2021@gmail.com',null)
on conflict (domain) do nothing;
-- Google connection storage (server-only: RLS on, no policies, no grants to app roles)
create table if not exists app_settings (key text primary key, value text not null, updated_at timestamptz not null default now());
create table if not exists oauth_states (state text primary key, created_at timestamptz not null default now());
alter table app_settings enable row level security;
alter table oauth_states enable row level security;
revoke all on app_settings, oauth_states from anon, authenticated;
grant all on app_settings, oauth_states to service_role;

-- Leads from sites with their own system: their id, for dedupe
alter table leads add column if not exists external_id text;
create unique index if not exists leads_site_external on leads(site_id, external_id) where external_id is not null;
