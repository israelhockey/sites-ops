// google-connect: one-click "Connect Google" for the dashboard.
// Step 1: /google-connect -> Google consent screen.
// Step 2 (Google redirects back): /google-connect?code=..&state=.. -> saves the refresh token, back to the dashboard.
import { createClient } from "npm:@supabase/supabase-js@2";

const DASH = "https://israelhockey.github.io/sites-ops/";
const SCOPES = "openid email https://www.googleapis.com/auth/webmasters.readonly https://www.googleapis.com/auth/analytics.readonly";
const ALLOWED = (Deno.env.get("GOOGLE_ALLOWED_EMAILS") ?? "israelhockey2021@gmail.com").toLowerCase().split(",").map((x) => x.trim());

Deno.serve(async (req) => {
  const url = new URL(req.url);
  const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
  const cid = Deno.env.get("GOOGLE_CLIENT_ID")!, cs = Deno.env.get("GOOGLE_CLIENT_SECRET")!;
  const redirect = `${Deno.env.get("SUPABASE_URL")}/functions/v1/google-connect`;
  const back = (msg: string) => Response.redirect(`${DASH}#/?google=${encodeURIComponent(msg)}`, 302);

  const code = url.searchParams.get("code"), state = url.searchParams.get("state");
  if (code && state) {
    const { data: st } = await db.from("oauth_states").delete().eq("state", state).select().maybeSingle();
    if (!st || Date.now() - new Date(st.created_at).getTime() > 15 * 60e3) return back("expired");
    const r = await fetch("https://oauth2.googleapis.com/token", {
      method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ code, client_id: cid, client_secret: cs, redirect_uri: redirect, grant_type: "authorization_code" }),
    });
    const t = await r.json();
    if (!t.refresh_token) { console.error("exchange failed", JSON.stringify(t)); return back("failed_" + (t.error ?? "no_refresh_token")); }
    // Only our own Google account may be connected.
    const info = await fetch(`https://oauth2.googleapis.com/tokeninfo?id_token=${t.id_token}`).then((r) => r.json()).catch(() => ({}));
    if (!info.email || !ALLOWED.includes(String(info.email).toLowerCase())) return back("wrongaccount");
    await db.from("app_settings").upsert({ key: "google_refresh_token", value: t.refresh_token, updated_at: new Date().toISOString() });
    await db.from("activity").insert({ note: "Google (Search Console + Analytics) connected" }).then(() => {}, () => {});
    return back("connected");
  }
  if (url.searchParams.get("error")) return back("denied");

  // Start: send to Google. The account is checked on the way back (see ALLOWED).
  const s = crypto.randomUUID();
  await db.from("oauth_states").insert({ state: s });
  const g = new URL("https://accounts.google.com/o/oauth2/v2/auth");
  g.search = new URLSearchParams({
    client_id: cid, redirect_uri: redirect, response_type: "code", scope: SCOPES,
    access_type: "offline", prompt: "consent", include_granted_scopes: "true", state: s,
  }).toString();
  return Response.redirect(g.toString(), 302);
});
