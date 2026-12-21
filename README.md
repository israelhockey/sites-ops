# Sites Ops

Dashboard for the lead sites and client sites we build and manage.

- `index.html`, `app.js`, `app.css`: the dashboard (static, hosted on GitHub Pages). Login required; data is protected by Supabase row-level security.
- `supabase/schema.sql`: database tables, views and policies.
- `supabase/functions/lead-intake`: receives leads from every site's form, saves them, and emails the site's renter.
- `supabase/functions/sync`: daily pull from Search Console, Analytics and Bing, plus hourly uptime checks.

Secrets (GOOGLE_SA_JSON, RESEND_API_KEY, BING_API_KEY, ALERT_EMAIL) live in Supabase Edge Function secrets, never in this repo.
