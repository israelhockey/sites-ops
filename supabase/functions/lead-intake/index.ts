// lead-intake: receives a lead from any of our sites, saves it, and emails it to the
// site's current renter (with a copy to us). Public endpoint, no login needed.
import { createClient } from "npm:@supabase/supabase-js@2";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Allow-Headers": "content-type",
};
const json = (o: unknown, status = 200) =>
  new Response(JSON.stringify(o), { status, headers: { ...cors, "Content-Type": "application/json" } });

const esc = (v: unknown) =>
  String(v ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]!));
const clip = (v: unknown, n = 500) => (v == null ? null : String(v).slice(0, n));
const FROM_DOMAIN = Deno.env.get("LEAD_FROM_DOMAIN") ?? "simplyailive.com";

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: cors });
  if (req.method !== "POST") return json({ success: false, error: "POST only" }, 405);

  let d: Record<string, unknown> = {};
  try { d = JSON.parse(await req.text()); } catch { return json({ success: false, error: "bad json" }, 400); }
  if (d._honey || d.botcheck) return json({ success: true }); // bots

  const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
  const host = String(d.site ?? "").toLowerCase().replace(/^www\./, "").trim();
  const { data: site } = await db.from("sites").select("*").eq("domain", host).maybeSingle();

  let renter: Record<string, string> | null = null;
  if (site?.renter_id) {
    const { data } = await db.from("renters").select("*").eq("id", site.renter_id).eq("active", true).maybeSingle();
    renter = data;
  }

  // external_id = the lead's id in the site's own system (dedupes live feed + backfill)
  const ext = clip(d.external_id, 80);
  const when = ext && typeof d.created_at === "string" && !isNaN(Date.parse(d.created_at)) ? new Date(d.created_at).toISOString() : undefined;
  const lead: Record<string, unknown> = {
    site_id: site?.id ?? null,
    source: "form", external_id: ext, ...(when ? { created_at: when } : {}),
    name: clip(d.name, 120), phone: clip(d.phone, 40), email: clip(d.email, 160),
    zip: clip(d.zip, 12), issue: clip(d.issue, 1000), page: clip(d.page, 300),
    raw: d,
  };
  if (ext && site) {
    const { data: dup } = await db.from("leads").select("id").eq("site_id", site.id).eq("external_id", ext).maybeSingle();
    if (dup) return json({ success: true, id: dup.id, duplicate: true });
  }
  const { data: saved, error } = await db.from("leads").insert(lead).select("id").single();
  if (error) return json({ success: false, error: "save failed" }, 500);
  if (d.notify === false) return json({ success: true, id: saved.id, emailed: false });

  // Email it out
  const to: string[] = [];
  if (renter?.email) to.push(renter.email);
  const cc = (site?.lead_cc ?? "").split(",").map((s: string) => s.trim()).filter(Boolean);
  if (!to.length && cc.length) to.push(cc.shift()!);
  const key = Deno.env.get("RESEND_API_KEY");
  let sent = false;
  if (key && to.length) {
    const siteName = site?.name ?? host ?? "Website";
    const rows: [string, unknown][] = [
      ["Name", lead.name], ["Phone", lead.phone], ["Email", lead.email], ["ZIP", lead.zip],
      ["What they need", lead.issue], ["Page", lead.page],
    ];
    const html = `<div style="font-family:Arial,sans-serif;font-size:15px;color:#1F2933">
<h2 style="margin:0 0 12px">New lead from ${esc(siteName)}</h2>
<table cellpadding="6" style="border-collapse:collapse">${rows.filter(r => r[1]).map(r =>
      `<tr><td style="color:#52606D;padding-right:16px"><b>${r[0]}</b></td><td>${esc(r[1])}</td></tr>`).join("")}</table>
${lead.phone ? `<p style="margin-top:16px"><a href="tel:${esc(String(lead.phone).replace(/[^0-9+]/g, ""))}" style="background:#C05621;color:#fff;padding:10px 16px;border-radius:6px;text-decoration:none">Call ${esc(lead.name || "them")} now</a></p>` : ""}
<p style="color:#7B8794;font-size:12px">Reply to this email to answer the customer directly.</p></div>`;
    const body: Record<string, unknown> = {
      from: `${siteName} <leads@${FROM_DOMAIN}>`,
      to, subject: `New lead: ${lead.name ?? "website visitor"}${lead.zip ? " (" + lead.zip + ")" : ""}`, html,
    };
    if (cc.length) body.cc = cc;
    if (lead.email && /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(String(lead.email))) body.reply_to = lead.email;
    const r = await fetch("https://api.resend.com/emails", {
      method: "POST", headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    sent = r.ok;
  }
  if (sent && renter) {
    await db.from("leads").update({ status: "sent", forwarded_to: renter.email, forwarded_at: new Date().toISOString() }).eq("id", saved.id);
  }
  return json({ success: true, id: saved.id, emailed: sent });
});
