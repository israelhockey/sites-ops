// sync: pulls daily data for every site (Search Console, Analytics, Bing) and checks uptime.
// Runs on a schedule; safe to call by anyone because it only refreshes data (throttled).
import { createClient } from "npm:@supabase/supabase-js@2";

const cors = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "authorization, content-type" };
const json = (o: unknown, s = 200) => new Response(JSON.stringify(o), { status: s, headers: { ...cors, "Content-Type": "application/json" } });
const day = (offset: number) => new Date(Date.now() - offset * 864e5).toISOString().slice(0, 10);

// ---- Google service-account auth (JWT -> access token) ----
async function googleToken(db: any): Promise<string | null> {
  // Preferred: the owner's own Google sign-in (refresh token saved by "Connect Google"), so every property the owner can see is readable.
  const saved = (await db.from("app_settings").select("value").eq("key", "google_refresh_token").maybeSingle()).data?.value;
  const rt = saved ?? Deno.env.get("GOOGLE_REFRESH_TOKEN"), cid = Deno.env.get("GOOGLE_CLIENT_ID"), cs = Deno.env.get("GOOGLE_CLIENT_SECRET");
  if (rt && cid && cs) {
    const r = await fetch("https://oauth2.googleapis.com/token", {
      method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ grant_type: "refresh_token", refresh_token: rt, client_id: cid, client_secret: cs }),
    });
    const t = await r.json();
    if (t.access_token) return t.access_token;
    console.error("google refresh failed", JSON.stringify(t));
  }
  // Fallback: service account
  const raw = Deno.env.get("GOOGLE_SA_JSON");
  if (!raw) return null;
  const sa = JSON.parse(raw);
  const now = Math.floor(Date.now() / 1000);
  const b64 = (o: unknown) => btoa(JSON.stringify(o)).replace(/=+$/, "").replace(/\+/g, "-").replace(/\//g, "_");
  const head = b64({ alg: "RS256", typ: "JWT" });
  const claim = b64({
    iss: sa.client_email, aud: "https://oauth2.googleapis.com/token", iat: now, exp: now + 3600,
    scope: "https://www.googleapis.com/auth/webmasters.readonly https://www.googleapis.com/auth/analytics.readonly",
  });
  const pem = sa.private_key.replace(/-----[^-]+-----/g, "").replace(/\s+/g, "");
  const der = Uint8Array.from(atob(pem), (c) => c.charCodeAt(0));
  const key = await crypto.subtle.importKey("pkcs8", der, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["sign"]);
  const sig = new Uint8Array(await crypto.subtle.sign("RSASSA-PKCS1-v1_5", key, new TextEncoder().encode(`${head}.${claim}`)));
  const sigB64 = btoa(String.fromCharCode(...sig)).replace(/=+$/, "").replace(/\+/g, "-").replace(/\//g, "_");
  const r = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: `grant_type=urn:ietf:params:oauth:grant-type:jwt-bearer&assertion=${head}.${claim}.${sigB64}`,
  });
  const t = await r.json();
  return t.access_token ?? null;
}

async function gsc(token: string, prop: string, dims: string[], start: string, end: string, rowLimit = 1000) {
  const r = await fetch(`https://www.googleapis.com/webmasters/v3/sites/${encodeURIComponent(prop)}/searchAnalytics/query`, {
    method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify({ startDate: start, endDate: end, dimensions: dims, rowLimit, dataState: "all" }),
  });
  if (!r.ok) throw new Error(`GSC ${prop} ${r.status}: ${(await r.text()).slice(0, 200)}`);
  return (await r.json()).rows ?? [];
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: cors });
  const url = new URL(req.url);
  const only = url.searchParams.get("only"); // "checks" for uptime-only runs
  const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);

  if (only === "bingtest") { // diagnose the Bing key without exposing it
    const k = Deno.env.get("BING_API_KEY") ?? "";
    const u = await fetch(`https://ssl.bing.com/webmaster/api.svc/json/GetUserSites?apikey=${encodeURIComponent(k.trim())}`);
    const site = url.searchParams.get("site") ?? "https://anjlocksmith.com/";
    const t = await fetch(`https://ssl.bing.com/webmaster/api.svc/json/GetRankAndTrafficStats?siteUrl=${encodeURIComponent(site)}&apikey=${encodeURIComponent(k.trim())}`);
    return json({ keyLen: k.length, keyHasSpace: k !== k.trim(), userSites: u.status, userSitesBody: (await u.text()).slice(0, 300), stats: t.status, statsBody: (await t.text()).slice(0, 300) });
  }
  if (only === "properties") { // list every Search Console property we can see
    const tk = await googleToken(db).catch(() => null);
    if (!tk) return json({ error: "no google" }, 400);
    const r = await fetch("https://www.googleapis.com/webmasters/v3/sites", { headers: { Authorization: `Bearer ${tk}` } }).then((r) => r.json());
    return json((r.siteEntry ?? []).map((x: any) => ({ site: x.siteUrl, level: x.permissionLevel })));
  }
  if (only !== "checks") {
    const { data: last } = await db.from("sync_runs").select("started_at").order("started_at", { ascending: false }).limit(1).maybeSingle();
    if (last && Date.now() - new Date(last.started_at).getTime() < 10 * 60 * 1000) return json({ skipped: "ran in last 10 minutes" });
  }
  const { data: run } = only === "checks" ? { data: null } : await db.from("sync_runs").insert({}).select("id").single();
  const { data: sites } = await db.from("sites").select("*").neq("status", "paused");
  const summary: Record<string, unknown> = {};
  const token = only === "checks" ? null : await googleToken(db).catch(() => null);
  const bingKey = Deno.env.get("BING_API_KEY")?.trim();

  // Fill in missing Search Console properties automatically
  let gscSites: string[] = [];
  if (token) {
    const r = await fetch("https://www.googleapis.com/webmasters/v3/sites", { headers: { Authorization: `Bearer ${token}` } });
    if (r.ok) gscSites = ((await r.json()).siteEntry ?? []).map((s: { siteUrl: string }) => s.siteUrl);
  }

  // Analytics properties by website host (for sites with no ga4_property yet)
  const host = (u: string) => { try { return new URL(u).hostname.replace(/^www\./, ""); } catch { return ""; } };
  let gaByHost: Record<string, string> | null = null;
  const gaLookup = async () => {
    if (gaByHost || !token) return gaByHost ?? {};
    gaByHost = {};
    const H = { headers: { Authorization: `Bearer ${token}` } };
    const acc = await fetch("https://analyticsadmin.googleapis.com/v1beta/accountSummaries?pageSize=200", H).then((r) => r.json()).catch(() => ({}));
    for (const a of acc.accountSummaries ?? []) for (const p of a.propertySummaries ?? []) {
      const ds = await fetch(`https://analyticsadmin.googleapis.com/v1beta/${p.property}/dataStreams`, H).then((r) => r.json()).catch(() => ({}));
      for (const d of ds.dataStreams ?? []) { const h = host(d.webStreamData?.defaultUri ?? ""); if (h && !gaByHost[h]) gaByHost[h] = p.property.split("/")[1]; }
    }
    return gaByHost;
  };
  // Bing sites in our Bing Webmaster account
  let bingSites: string[] | null = null;
  const bingLookup = async () => {
    if (bingSites || !bingKey) return bingSites ?? [];
    const r = await fetch(`https://ssl.bing.com/webmaster/api.svc/json/GetUserSites?apikey=${bingKey}`).then((r) => r.json()).catch(() => ({}));
    bingSites = (r.d ?? []).map((x: { Url: string }) => x.Url);
    return bingSites;
  };

  for (const s of sites ?? []) {
    const out: Record<string, unknown> = {};
    // Uptime
    try {
      const t0 = Date.now();
      const r = await fetch(`https://${s.domain}/`, { redirect: "follow", signal: AbortSignal.timeout(15000) });
      await db.from("checks").insert({ site_id: s.id, up: r.ok, status_code: r.status, ms: Date.now() - t0 });
      out.up = r.ok;
    } catch (e) {
      await db.from("checks").insert({ site_id: s.id, up: false, note: String(e).slice(0, 200) });
      out.up = false;
    }
    if (only === "checks") { summary[s.domain] = out; continue; }

    // Search Console
    let prop = s.gsc_property;
    if (!prop && gscSites.length) {
      prop = gscSites.find((p) => p === `sc-domain:${s.domain}`) ??
        gscSites.find((p) => p.replace(/^https?:\/\/(www\.)?/, "").replace(/\/$/, "") === s.domain) ?? null;
      if (prop) await db.from("sites").update({ gsc_property: prop }).eq("id", s.id);
    }
    if (token && prop) {
      try {
        const start = day(16), end = day(1);
        const daily = await gsc(token, prop, ["date"], start, end);
        if (daily.length) await db.from("gsc_daily").upsert(daily.map((r: any) => ({
          site_id: s.id, date: r.keys[0], clicks: r.clicks, impressions: r.impressions, ctr: r.ctr, position: r.position })));
        const q = await gsc(token, prop, ["date", "query"], day(8), end, 5000);
        if (q.length) await db.from("gsc_queries").upsert(q.map((r: any) => ({
          site_id: s.id, date: r.keys[0], query: r.keys[1].slice(0, 300), clicks: r.clicks, impressions: r.impressions, position: r.position })));
        const p = await gsc(token, prop, ["date", "page"], day(8), end, 5000);
        if (p.length) await db.from("gsc_pages").upsert(p.map((r: any) => ({
          site_id: s.id, date: r.keys[0], page: r.keys[1].slice(0, 500), clicks: r.clicks, impressions: r.impressions, position: r.position })));
        out.gsc = { days: daily.length, queries: q.length, pages: p.length };
      } catch (e) { out.gsc = String(e).slice(0, 200); }
    } else out.gsc = token ? "no Search Console access" : "no Google key";

    // Google Analytics (auto-link the property by website address)
    if (token && !s.ga4_property) {
      const id = (await gaLookup())[s.domain.replace(/^www\./, "")];
      if (id) { s.ga4_property = id; await db.from("sites").update({ ga4_property: id }).eq("id", s.id); }
    }
    if (token && s.ga4_property) {
      try {
        const r = await fetch(`https://analyticsdata.googleapis.com/v1beta/properties/${s.ga4_property}:runReport`, {
          method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
          body: JSON.stringify({ dateRanges: [{ startDate: "30daysAgo", endDate: "today" }], dimensions: [{ name: "date" }],
            metrics: [{ name: "activeUsers" }, { name: "sessions" }, { name: "keyEvents" }] }),
        });
        if (!r.ok) throw new Error(`GA4 ${r.status}: ${(await r.text()).slice(0, 200)}`);
        const rows = (await r.json()).rows ?? [];
        if (rows.length) await db.from("ga_daily").upsert(rows.map((x: any) => {
          const d = x.dimensionValues[0].value;
          return { site_id: s.id, date: `${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6)}`,
            users: +x.metricValues[0].value, sessions: +x.metricValues[1].value, key_events: +x.metricValues[2].value };
        }));
        out.ga = rows.length;
      } catch (e) { out.ga = String(e).slice(0, 200); }
    }

    // Bing (auto-link the site from our Bing Webmaster account)
    if (bingKey && !s.bing_site) {
      const b = (await bingLookup()).find((u) => host(u) === s.domain.replace(/^www\./, ""));
      if (b) { s.bing_site = b; await db.from("sites").update({ bing_site: b }).eq("id", s.id); }
    }
    if (bingKey && s.bing_site) {
      try {
        const r = await fetch(`https://ssl.bing.com/webmaster/api.svc/json/GetRankAndTrafficStats?siteUrl=${encodeURIComponent(s.bing_site)}&apikey=${bingKey}`);
        if (!r.ok) throw new Error(`Bing ${r.status}`);
        const rows = (await r.json()).d ?? [];
        const recs = rows.map((x: any) => ({
          site_id: s.id, date: new Date(+String(x.Date).match(/\d+/)![0]).toISOString().slice(0, 10),
          clicks: x.Clicks, impressions: x.Impressions })).filter((x: any) => x.date >= day(60));
        if (recs.length) await db.from("bing_daily").upsert(recs);
        out.bing = recs.length;
      } catch (e) { out.bing = String(e).slice(0, 200); }
    }
    summary[s.domain] = out;
  }

  // Down-site alert email
  const down = Object.entries(summary).filter(([, v]: any) => v.up === false).map(([k]) => k);
  const key = Deno.env.get("RESEND_API_KEY"), alertTo = Deno.env.get("ALERT_EMAIL");
  if (down.length && key && alertTo) {
    await fetch("https://api.resend.com/emails", {
      method: "POST", headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
      body: JSON.stringify({ from: `Sites Monitor <alerts@${Deno.env.get("LEAD_FROM_DOMAIN") ?? "simplyailive.com"}>`, to: [alertTo],
        subject: `Site down: ${down.join(", ")}`, html: `<p>These sites did not load just now: <b>${down.join(", ")}</b></p>` }),
    });
  }
  if (run) await db.from("sync_runs").update({ finished_at: new Date().toISOString(), summary }).eq("id", run.id);
  return json({ ok: true, summary });
});
