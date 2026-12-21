// Sites Ops dashboard. Data lives in Supabase; only signed-in team members can read it.
const SB_URL = 'https://dcejfylwmcifildldner.supabase.co';
const SB_KEY = 'sb_publishable_tSPkZoCHBA8ZKqXzF1ArKQ_vPuxaqhV';
const sb = supabase.createClient(SB_URL, SB_KEY);
const $app = document.getElementById('app');

// ---------- helpers ----------
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const num = v => (v == null || v === '' ? '–' : Number(v).toLocaleString('en-US'));
const pos = v => (v == null ? '–' : Number(v).toFixed(1));
const ago = d => {
  if (!d) return '';
  const s = (Date.now() - new Date(d).getTime()) / 1000;
  if (s < 3600) return Math.max(1, Math.round(s / 60)) + 'm ago';
  if (s < 86400) return Math.round(s / 3600) + 'h ago';
  return Math.round(s / 86400) + 'd ago';
};
const fmtDate = d => new Date(d).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
const isoDay = off => new Date(Date.now() - off * 864e5).toISOString().slice(0, 10);
function posDelta(now, prev) {
  if (now == null || prev == null) return '';
  const d = prev - now; // lower position number is better
  if (Math.abs(d) < 0.1) return '<span class="muted">±0</span>';
  return d > 0 ? `<span class="up-g">▲${d.toFixed(1)}</span>` : `<span class="dn-r">▼${(-d).toFixed(1)}</span>`;
}
async function q(p) { const { data, error } = await p; if (error) { console.error(error); throw error; } return data; }
function toast(msg) { const t = document.createElement('div'); t.textContent = msg; t.style.cssText = 'position:fixed;bottom:16px;left:50%;transform:translateX(-50%);background:#1F2933;color:#fff;padding:10px 16px;border-radius:8px;z-index:9;font-size:14px'; document.body.appendChild(t); setTimeout(() => t.remove(), 2600); }

// Simple line chart (SVG). series: [{name,color,values:[...]}], labels: [...]
function lineChart(labels, series, { h = 220, invert = false } = {}) {
  const w = 760, l = 40, r = 12, t = 14, b = 30, pw = w - l - r, ph = h - t - b;
  const all = series.flatMap(s => s.values.filter(v => v != null));
  if (!all.length) return '<div class="empty">No data yet</div>';
  let lo = Math.min(...all), hi = Math.max(...all);
  if (!invert) lo = 0;
  if (hi === lo) hi = lo + 1;
  const x = i => l + (labels.length < 2 ? pw / 2 : (i * pw) / (labels.length - 1));
  const y = v => invert ? t + ((v - lo) / (hi - lo)) * ph : t + ph - ((v - lo) / (hi - lo)) * ph;
  let s = `<svg viewBox="0 0 ${w} ${h}" role="img">`;
  for (let k = 0; k <= 4; k++) {
    const v = lo + ((hi - lo) * k) / 4, yy = y(v);
    s += `<line x1="${l}" x2="${w - r}" y1="${yy}" y2="${yy}" stroke="#E4E7EB"/><text x="${l - 6}" y="${yy + 4}" font-size="11" fill="#616E7C" text-anchor="end">${invert ? v.toFixed(0) : Math.round(v)}</text>`;
  }
  const step = Math.ceil(labels.length / 8);
  labels.forEach((lb, i) => { if (i % step === 0 || i === labels.length - 1) s += `<text x="${x(i)}" y="${h - 10}" font-size="11" fill="#616E7C" text-anchor="middle">${esc(lb.slice(5))}</text>`; });
  series.forEach(se => {
    const pts = se.values.map((v, i) => (v == null ? null : `${x(i)},${y(v)}`)).filter(Boolean);
    s += `<polyline fill="none" stroke="${se.color}" stroke-width="2.5" points="${pts.join(' ')}"/>`;
    se.values.forEach((v, i) => { if (v != null) s += `<circle cx="${x(i)}" cy="${y(v)}" r="3" fill="${se.color}"><title>${esc(se.name)} ${esc(labels[i])}: ${invert ? Number(v).toFixed(1) : v}</title></circle>`; });
  });
  s += '</svg>';
  const legend = series.length > 1 ? `<div class="row small">${series.map(se => `<span><span class="dot" style="background:${se.color}"></span> ${esc(se.name)}</span>`).join('')}</div>` : '';
  return `<div class="chart">${s}${legend}</div>`;
}

// ---------- auth ----------
async function requireLogin() {
  const { data: { session } } = await sb.auth.getSession();
  document.getElementById('signout').hidden = !session;
  if (session) return true;
  document.getElementById('nav').style.visibility = 'hidden';
  $app.innerHTML = `<div class="card login"><h1>Sign in</h1><p class="muted">Enter your email. We'll email you a sign-in code (and link).</p>
  <form id="lf"><label>Email<input id="le" type="email" required autocomplete="email"></label><p><button>Send code</button></p></form>
  <form id="cf" hidden><label>Code from the email<input id="lc" inputmode="numeric" autocomplete="one-time-code" maxlength="10" required></label><p><button>Sign in</button></p></form>
  <p id="lm" class="muted small"></p></div>`;
  const msg = t => document.getElementById('lm').textContent = t;
  const why = e => /rate|too many|seconds/i.test(e.message) ? 'Too many emails sent in the last hour. Use the code from the last email, or wait a bit.' : /not allowed|not found|signups/i.test(e.message) ? 'That email is not on the team list.' : e.message;
  document.getElementById('lf').onsubmit = async e => {
    e.preventDefault();
    const { error } = await sb.auth.signInWithOtp({ email: document.getElementById('le').value.trim(), options: { shouldCreateUser: false, emailRedirectTo: location.origin + location.pathname } });
    document.getElementById('cf').hidden = false;
    msg(error ? why(error) : 'Check your inbox and type the code here.');
  };
  document.getElementById('cf').onsubmit = async e => {
    e.preventDefault();
    const { error } = await sb.auth.verifyOtp({ email: document.getElementById('le').value.trim(), token: document.getElementById('lc').value.trim(), type: 'email' });
    if (error) msg(/expired|invalid/i.test(error.message) ? 'That code is wrong or expired. Send a new one.' : error.message);
  };
  return false;
}
document.getElementById('signout').onclick = async () => { await sb.auth.signOut(); location.hash = '#/'; location.reload(); };
sb.auth.onAuthStateChange((ev) => { if (ev === 'SIGNED_IN') { document.getElementById('nav').style.visibility = ''; route(); } });

// ---------- router ----------
async function route() {
  if (!(await requireLogin())) return;
  document.getElementById('nav').style.visibility = '';
  let h = location.hash.replace(/^#/, '') || '/';
  const gm = h.match(/[?&]google=([\w-]+)/);
  if (gm) {
    h = h.split('?')[0]; history.replaceState(null, '', location.pathname + '#' + h);
    toast({ connected: 'Google connected. Pulling your data now…', denied: 'Google connection was cancelled', expired: 'That link expired, click Connect Google again', signin: 'Sign in first, then click Connect Google', wrongaccount: 'Use the israelhockey2021@gmail.com Google account', failed: 'Google connection failed, try again' }[gm[1]] || 'Google: ' + gm[1]);
    if (gm[1] === 'connected') fetch(SB_URL + '/functions/v1/sync?force=1').then(() => route()).catch(() => {});
  }
  if (!h.startsWith('/')) { history.replaceState(null, '', location.pathname); h = '/'; } // sign-in link tokens
  document.querySelectorAll('nav a').forEach(a => a.classList.toggle('on', a.getAttribute('href') === '#' + h || (h.startsWith('/site') && a.getAttribute('href') === '#/')));
  const [, page, id, tab] = h.split('/');
  try {
    if (!page) return await overview();
    if (page === 'site') return await sitePage(id, tab || 'performance');
    if (page === 'leads') return await leadsPage();
    if (page === 'renters') return await rentersPage();
    if (page === 'add') return await addSite();
    if (page === 'niches') return await nichesPage();
    $app.innerHTML = '<div class="empty">Page not found</div>';
  } catch (e) {
    $app.innerHTML = `<div class="card">Something went wrong loading this page. <span class="muted small">${esc(e.message || e)}</span></div>`;
  }
}
window.addEventListener('hashchange', route);

// ---------- overview ----------
async function overview() {
  const [sites, run] = await Promise.all([
    q(sb.from('site_overview').select('*').order('name')),
    q(sb.from('sync_runs').select('started_at,finished_at').order('started_at', { ascending: false }).limit(1)),
  ]);
  const tot = k => sites.reduce((a, s) => a + (+s[k] || 0), 0);
  const last = run[0];
  $app.innerHTML = `
  <div class="row"><h1>All sites</h1><span class="right muted small">${last ? 'Data updated ' + ago(last.finished_at || last.started_at) : 'No data pulled yet'}</span>
  <button class="small ghost" id="gconnect" style="color:var(--brand)">Connect Google</button>
  <button class="small ghost" id="syncnow" style="color:var(--brand)">Refresh data</button></div>
  <div class="kpis">
    <div class="kpi"><b>${sites.length}</b><span>Sites</span></div>
    <div class="kpi"><b>${num(tot('clicks_28d'))}</b><span>Google clicks, 28 days</span></div>
    <div class="kpi"><b>${num(tot('impr_28d'))}</b><span>Google impressions, 28 days</span></div>
    <div class="kpi"><b>${num(tot('leads_28d'))}</b><span>Leads, 28 days</span></div>
    <div class="kpi"><b>${num(tot('leads_new'))}</b><span>New leads to handle</span></div>
    <div class="kpi"><b>${sites.filter(s => s.renter_id).length}/${sites.filter(s => s.kind === 'owned').length}</b><span>Owned sites rented</span></div>
  </div>
  <div class="grid">${sites.map(s => `
    <a class="site" href="#/site/${s.id}">
      <h3><span class="dot ${s.last_up === true ? 'up' : s.last_up === false ? 'down' : ''}" title="${s.last_up === false ? 'Down' : 'Up'}"></span>${esc(s.name || s.domain)}
        <span class="tag ${s.kind}">${s.kind}</span>${s.leads_new ? `<span class="tag new">${s.leads_new} new</span>` : ''}</h3>
      <div class="muted small">${esc(s.domain)} · ${esc([s.niche, s.city].filter(Boolean).join(', '))}</div>
      <div class="small" style="margin-top:4px">${s.kind === 'owned' ? (s.renter_name ? 'Rented to <b>' + esc(s.renter_name) + '</b>' : '<span class="muted">Not rented yet</span>') : ''}</div>
      <div class="stats">
        <div><b>${num(s.clicks_7d)}</b><span>clicks 7d</span></div>
        <div><b>${num(s.impr_7d)}</b><span>impr. 7d</span></div>
        <div><b>${pos(s.pos_7d)}</b><span>avg pos ${posDelta(s.pos_7d, s.pos_prev_7d)}</span></div>
        <div><b>${num(s.leads_28d)}</b><span>leads 28d</span></div>
      </div>
      <div class="muted small" style="margin-top:8px">Launch checklist ${esc(s.launch_progress || '')}${s.gsc_property ? '' : ' · <span class="dn-r">Search Console not connected</span>'}</div>
    </a>`).join('') || '<div class="empty">No sites yet. <a href="#/add">Add your first site</a>.</div>'}</div>`;
  document.getElementById('gconnect').onclick = async () => {
    const { data: { session } } = await sb.auth.getSession();
    location.href = SB_URL + '/functions/v1/google-connect?t=' + encodeURIComponent(session?.access_token || '');
  };
  document.getElementById('syncnow').onclick = async e => {
    e.target.disabled = true; e.target.textContent = 'Refreshing…';
    const r = await fetch(SB_URL + '/functions/v1/sync').then(r => r.json()).catch(() => ({}));
    toast(r.skipped ? 'Already refreshed in the last 10 minutes' : 'Data refreshed');
    route();
  };
}

// ---------- site page ----------
async function sitePage(id, tab) {
  const site = (await q(sb.from('site_overview').select('*').eq('id', id)))[0];
  if (!site) { $app.innerHTML = '<div class="empty">Site not found</div>'; return; }
  const tabs = [['performance', 'Performance'], ['keywords', 'Keywords'], ['pages', 'Pages'], ['leads', 'Leads'], ['renter', site.kind === 'owned' ? 'Renter' : 'Client'], ['launch', 'Launch checklist'], ['settings', 'Settings'], ['log', 'Log']];
  $app.innerHTML = `
  <div class="row"><h1 style="margin-bottom:0">${esc(site.name || site.domain)}</h1><span class="tag ${site.kind}">${site.kind}</span>
    <span class="dot ${site.last_up === true ? 'up' : site.last_up === false ? 'down' : ''}"></span></div>
  <div class="muted small"><a href="https://${esc(site.domain)}" target="_blank" rel="noopener">${esc(site.domain)}</a> · ${esc([site.niche, site.city, site.state].filter(Boolean).join(', '))}
   ${site.gsc_property ? ` · <a target="_blank" rel="noopener" href="https://search.google.com/search-console?resource_id=${encodeURIComponent(site.gsc_property)}">Search Console</a>` : ''}
   ${site.ga4_property ? ` · <a target="_blank" rel="noopener" href="https://analytics.google.com/analytics/web/#/p${esc(site.ga4_property)}/reports/intelligenthome">Analytics</a>` : ''}
   ${site.bing_site ? ` · <a target="_blank" rel="noopener" href="https://www.bing.com/webmasters/home?siteUrl=${encodeURIComponent(site.bing_site)}">Bing</a>` : ''}</div>
  <div class="tabs">${tabs.map(([k, v]) => `<a href="#/site/${id}/${k}" class="${k === tab ? 'on' : ''}">${v}${k === 'leads' && site.leads_new ? ' (' + site.leads_new + ')' : ''}</a>`).join('')}</div>
  <div id="tab"></div>`;
  const el = document.getElementById('tab');
  const fn = { performance: tabPerformance, keywords: tabKeywords, pages: tabPages, leads: tabLeads, renter: tabRenter, launch: tabLaunch, settings: tabSettings, log: tabLog }[tab] || tabPerformance;
  await fn(site, el);
}

async function tabPerformance(site, el) {
  const since = isoDay(30);
  const [g, a, b, c] = await Promise.all([
    q(sb.from('gsc_daily').select('*').eq('site_id', site.id).gte('date', since).order('date')),
    q(sb.from('ga_daily').select('*').eq('site_id', site.id).gte('date', since).order('date')),
    q(sb.from('bing_daily').select('*').eq('site_id', site.id).gte('date', since).order('date')),
    q(sb.from('checks').select('*').eq('site_id', site.id).order('checked_at', { ascending: false }).limit(1)),
  ]);
  const lb = g.map(r => r.date);
  el.innerHTML = `
  <div class="kpis">
    <div class="kpi"><b>${num(site.clicks_28d)}</b><span>Google clicks, 28 days</span></div>
    <div class="kpi"><b>${num(site.impr_28d)}</b><span>Google impressions, 28 days</span></div>
    <div class="kpi"><b>${pos(site.pos_7d)} ${posDelta(site.pos_7d, site.pos_prev_7d)}</b><span>Avg Google position, 7 days</span></div>
    <div class="kpi"><b>${num(site.users_28d)}</b><span>Visitors, 28 days (Analytics)</span></div>
    <div class="kpi"><b>${num(site.leads_28d)}</b><span>Leads, 28 days</span></div>
    <div class="kpi"><b>${c[0] ? (c[0].up ? 'Up' : 'Down') : '–'}</b><span>${c[0] ? 'Checked ' + ago(c[0].checked_at) + (c[0].ms ? ', ' + c[0].ms + ' ms' : '') : 'Not checked yet'}</span></div>
  </div>
  ${!site.gsc_property ? '<div class="note">Search Console isn\'t connected for this site yet. Add our dashboard Google address as a user on its Search Console property, then refresh.</div>' : ''}
  <div class="card"><h2 style="margin-top:0">Google search, daily</h2>${lineChart(lb, [{ name: 'Impressions', color: '#2B6CB0', values: g.map(r => r.impressions) }, { name: 'Clicks', color: '#C05621', values: g.map(r => r.clicks) }])}
  <p class="muted small">Search Console data runs 2–3 days behind.</p></div>
  <div class="card"><h2 style="margin-top:0">Average Google position, daily <span class="muted small">(lower is better)</span></h2>${lineChart(lb, [{ name: 'Avg position', color: '#2F855A', values: g.map(r => r.position) }], { invert: true })}</div>
  <div class="card"><h2 style="margin-top:0">Visitors (Analytics)</h2>${lineChart(a.map(r => r.date), [{ name: 'Visitors', color: '#6B46C1', values: a.map(r => r.users) }, { name: 'Lead events', color: '#C05621', values: a.map(r => r.key_events) }])}</div>
  <div class="card"><h2 style="margin-top:0">Bing</h2>${lineChart(b.map(r => r.date), [{ name: 'Impressions', color: '#2B6CB0', values: b.map(r => r.impressions) }, { name: 'Clicks', color: '#C05621', values: b.map(r => r.clicks) }])}</div>`;
}

async function tabKeywords(site, el) {
  const rows = await q(sb.from('gsc_queries').select('*').eq('site_id', site.id).gte('date', isoDay(10)).order('date'));
  const by = {};
  rows.forEach(r => { (by[r.query] ||= []).push(r); });
  const list = Object.entries(by).map(([k, rs]) => {
    const latest = rs[rs.length - 1], first = rs[0];
    const impr = rs.reduce((a, r) => a + r.impressions, 0), clicks = rs.reduce((a, r) => a + r.clicks, 0);
    return { k, latest: latest.position, first: rs.length > 1 ? first.position : null, impr, clicks, days: rs.length, seen: latest.date };
  }).sort((a, b) => b.impr - a.impr);
  el.innerHTML = `<div class="card"><p class="muted small" style="margin-top:0">Every Google search this site showed up for in the last 10 days, with its latest position and the change since it was first seen in that window. Free data from Search Console.</p>
  <input id="kf" placeholder="Filter keywords…" style="max-width:320px;margin-bottom:8px">
  <div class="tablewrap"><table><thead><tr><th>Search</th><th class="n">Position</th><th class="n">Change</th><th class="n">Impr.</th><th class="n">Clicks</th><th class="n">Last seen</th></tr></thead>
  <tbody id="kb">${list.map(r => `<tr data-k="${esc(r.k.toLowerCase())}"><td>${esc(r.k)}</td><td class="n"><b>${pos(r.latest)}</b></td><td class="n">${posDelta(r.latest, r.first)}</td><td class="n">${num(r.impr)}</td><td class="n">${num(r.clicks)}</td><td class="n muted">${esc(r.seen.slice(5))}</td></tr>`).join('') || '<tr><td colspan="6" class="empty">No search data yet</td></tr>'}</tbody></table></div></div>`;
  document.getElementById('kf').oninput = e => { const v = e.target.value.toLowerCase(); document.querySelectorAll('#kb tr[data-k]').forEach(tr => tr.style.display = tr.dataset.k.includes(v) ? '' : 'none'); };
}

async function tabPages(site, el) {
  const rows = await q(sb.from('gsc_pages').select('*').eq('site_id', site.id).gte('date', isoDay(10)));
  const by = {};
  rows.forEach(r => { const o = (by[r.page] ||= { impr: 0, clicks: 0, pw: 0 }); o.impr += r.impressions; o.clicks += r.clicks; o.pw += r.position * r.impressions; });
  const list = Object.entries(by).map(([p, o]) => ({ p, ...o, pos: o.impr ? o.pw / o.impr : null })).sort((a, b) => b.impr - a.impr);
  el.innerHTML = `<div class="card"><div class="tablewrap"><table><thead><tr><th>Page</th><th class="n">Impr. 10d</th><th class="n">Clicks</th><th class="n">Avg pos</th></tr></thead><tbody>
  ${list.map(r => `<tr><td><a href="${esc(r.p)}" target="_blank" rel="noopener">${esc(r.p.replace(/^https?:\/\/[^/]+/, '') || '/')}</a></td><td class="n">${num(r.impr)}</td><td class="n">${num(r.clicks)}</td><td class="n">${pos(r.pos)}</td></tr>`).join('') || '<tr><td colspan="4" class="empty">No page data yet</td></tr>'}
  </tbody></table></div></div>`;
}

const STATUSES = ['new', 'sent', 'contacted', 'booked', 'lost', 'spam'];
function leadsTable(leads, showSite, sitesById = {}) {
  return `<div class="tablewrap"><table><thead><tr><th>When</th>${showSite ? '<th>Site</th>' : ''}<th>Name</th><th>Phone</th><th>Details</th><th>Source</th><th>Status</th></tr></thead><tbody>
  ${leads.map(l => `<tr><td class="small">${fmtDate(l.created_at)}</td>${showSite ? `<td class="small">${esc(sitesById[l.site_id]?.name || '–')}</td>` : ''}
    <td>${esc(l.name || '')}${l.email ? `<div class="small"><a href="mailto:${esc(l.email)}">${esc(l.email)}</a></div>` : ''}</td>
    <td class="small">${l.phone ? `<a href="tel:${esc(l.phone.replace(/[^0-9+]/g, ''))}">${esc(l.phone)}</a>` : ''}</td>
    <td class="small">${esc(l.issue || '')}${l.zip ? ' · ' + esc(l.zip) : ''}${l.forwarded_to ? `<div class="muted">Sent to ${esc(l.forwarded_to)}</div>` : ''}</td>
    <td class="small">${esc(l.source)}</td>
    <td><select data-lead="${l.id}" style="min-width:110px">${STATUSES.map(s => `<option ${s === l.status ? 'selected' : ''}>${s}</option>`).join('')}</select></td></tr>`).join('') || `<tr><td colspan="${showSite ? 7 : 6}" class="empty">No leads yet</td></tr>`}
  </tbody></table></div>`;
}
function wireLeadStatus(root) {
  root.querySelectorAll('select[data-lead]').forEach(s => s.onchange = async () => { await q(sb.from('leads').update({ status: s.value }).eq('id', s.dataset.lead)); toast('Lead updated'); });
}

async function tabLeads(site, el) {
  const leads = await q(sb.from('leads').select('*').eq('site_id', site.id).order('created_at', { ascending: false }).limit(200));
  el.innerHTML = `<div class="card">${leadsTable(leads, false)}</div>
  <div class="card"><h2 style="margin-top:0">Log a phone call lead</h2><form class="f" id="cl">
   <label>Name<input name="name"></label><label>Phone<input name="phone"></label><label>ZIP<input name="zip"></label>
   <label style="grid-column:1/-1">What they need<textarea name="issue"></textarea></label><div><button>Save call lead</button></div></form></div>`;
  wireLeadStatus(el);
  document.getElementById('cl').onsubmit = async e => {
    e.preventDefault(); const f = Object.fromEntries(new FormData(e.target));
    await q(sb.from('leads').insert({ site_id: site.id, source: 'call', ...f })); toast('Call lead saved'); route();
  };
}

async function tabRenter(site, el) {
  const [renters, hist] = await Promise.all([
    q(sb.from('renters').select('*').order('name')),
    q(sb.from('rentals').select('*, renters(name)').eq('site_id', site.id).order('started_on', { ascending: false })),
  ]);
  const cur = renters.find(r => r.id === site.renter_id);
  el.innerHTML = `
  <div class="card"><h2 style="margin-top:0">${site.kind === 'owned' ? 'Who gets this site\'s leads' : 'Client contact for leads'}</h2>
   ${cur ? `<p><b>${esc(cur.name)}</b>${cur.company ? ' · ' + esc(cur.company) : ''}<br>${esc(cur.email || 'no email')} · ${esc(cur.phone || 'no phone')}${cur.monthly_price ? ' · $' + num(cur.monthly_price) + '/mo' : ''}</p>` : '<p class="muted">No one assigned. Leads go only to the copy address below.</p>'}
   <form class="f" id="assign"><label>Assign to<select name="renter"><option value="">— nobody —</option>${renters.filter(r => r.active).map(r => `<option value="${r.id}" ${r.id === site.renter_id ? 'selected' : ''}>${esc(r.name)}${r.company ? ' (' + esc(r.company) + ')' : ''}</option>`).join('')}</select></label>
   <label>Monthly price for this site ($)<input name="price" type="number" step="1" value="${cur?.monthly_price ?? ''}"></label>
   <label>Always copy leads to<input name="cc" value="${esc(site.lead_cc || '')}" placeholder="you@example.com, other@example.com"></label>
   <div style="align-self:end"><button>Save</button></div></form>
   <p class="muted small">Form leads are emailed to the assigned person the moment they come in, with a copy to the address above. Phone calls: set call forwarding to their number in your phone system.</p></div>
  <div class="card"><h2 style="margin-top:0">Add a new renter or client contact</h2><form class="f" id="nr">
   <label>Name<input name="name" required></label><label>Company<input name="company"></label><label>Email (receives leads)<input name="email" type="email"></label><label>Phone<input name="phone"></label>
   <div style="align-self:end"><button>Add and assign to this site</button></div></form></div>
  <div class="card"><h2 style="margin-top:0">History</h2>${hist.length ? `<table><tbody>${hist.map(h => `<tr><td>${esc(h.renters?.name || '')}</td><td class="small">${esc(h.started_on)} → ${esc(h.ended_on || 'now')}</td><td class="n small">${h.monthly_price ? '$' + num(h.monthly_price) + '/mo' : ''}</td></tr>`).join('')}</tbody></table>` : '<p class="muted">No history yet</p>'}</div>`;

  async function assign(renterId, price) {
    const today = new Date().toISOString().slice(0, 10);
    if (site.renter_id !== (renterId || null)) {
      await q(sb.from('rentals').update({ ended_on: today }).eq('site_id', site.id).is('ended_on', null));
      if (renterId) await q(sb.from('rentals').insert({ site_id: site.id, renter_id: renterId, monthly_price: price || null }));
      await q(sb.from('activity').insert({ site_id: site.id, note: renterId ? `Leads now go to ${renters.find(r => r.id === renterId)?.name || 'new renter'}` : 'Renter removed' }));
    }
    await q(sb.from('sites').update({ renter_id: renterId || null }).eq('id', site.id));
    if (renterId && price) await q(sb.from('renters').update({ monthly_price: price }).eq('id', renterId));
  }
  document.getElementById('assign').onsubmit = async e => {
    e.preventDefault(); const f = Object.fromEntries(new FormData(e.target));
    await assign(f.renter, f.price ? +f.price : null);
    await q(sb.from('sites').update({ lead_cc: f.cc.trim() || null }).eq('id', site.id));
    toast('Saved'); route();
  };
  document.getElementById('nr').onsubmit = async e => {
    e.preventDefault(); const f = Object.fromEntries(new FormData(e.target));
    const [r] = await q(sb.from('renters').insert({ name: f.name, company: f.company || null, email: f.email || null, phone: f.phone || null }).select());
    renters.push(r); await assign(r.id, null); toast('Added and assigned'); route();
  };
}

async function tabLaunch(site, el) {
  const steps = await q(sb.from('launch_steps').select('*').eq('site_id', site.id).order('sort'));
  el.innerHTML = `<div class="card"><p class="muted small" style="margin-top:0">Every new site goes through these steps. Tick them off as they're done.</p>
  ${steps.map(s => `<label class="check ${s.done ? 'done' : ''}"><input type="checkbox" data-step="${esc(s.step)}" ${s.done ? 'checked' : ''}><span>${esc(s.step)}${s.done_at ? `<span class="muted small"> · ${new Date(s.done_at).toLocaleDateString()}</span>` : ''}</span></label>`).join('')}</div>`;
  el.querySelectorAll('input[data-step]').forEach(cb => cb.onchange = async () => {
    await q(sb.from('launch_steps').update({ done: cb.checked, done_at: cb.checked ? new Date().toISOString() : null }).eq('site_id', site.id).eq('step', cb.dataset.step));
    cb.closest('.check').classList.toggle('done', cb.checked);
  });
}

async function tabSettings(site, el) {
  const F = [['name', 'Site name'], ['domain', 'Domain'], ['niche', 'Niche'], ['city', 'City'], ['state', 'State'], ['phone', 'Phone on site'],
    ['gsc_property', 'Search Console property (auto-detected)'], ['ga4_property', 'Analytics property ID (numbers only)'], ['bing_site', 'Bing site URL'], ['launched_on', 'Launched on']];
  el.innerHTML = `<div class="card"><form class="f" id="sf">
  ${F.map(([k, l]) => `<label>${l}<input name="${k}" ${k === 'launched_on' ? 'type="date"' : ''} value="${esc(site[k] || '')}"></label>`).join('')}
  <label>Type<select name="kind">${['owned', 'client'].map(v => `<option ${v === site.kind ? 'selected' : ''}>${v}</option>`).join('')}</select></label>
  <label>Status<select name="status">${['research', 'building', 'live', 'paused'].map(v => `<option ${v === site.status ? 'selected' : ''}>${v}</option>`).join('')}</select></label>
  <label style="grid-column:1/-1">Notes<textarea name="notes">${esc(site.notes || '')}</textarea></label>
  <div><button>Save settings</button></div></form></div>`;
  document.getElementById('sf').onsubmit = async e => {
    e.preventDefault(); const f = Object.fromEntries(new FormData(e.target));
    Object.keys(f).forEach(k => { if (f[k] === '') f[k] = null; });
    if (f.domain) f.domain = f.domain.toLowerCase().replace(/^https?:\/\//, '').replace(/^www\./, '').replace(/\/.*$/, '');
    await q(sb.from('sites').update(f).eq('id', site.id)); toast('Saved'); route();
  };
}

async function tabLog(site, el) {
  const items = await q(sb.from('activity').select('*').eq('site_id', site.id).order('at', { ascending: false }).limit(200));
  el.innerHTML = `<div class="card"><form id="lg" class="row"><input name="note" placeholder="What was done? e.g. Added 3 town pages" style="flex:1;min-width:220px"><button>Add</button></form>
  <table style="margin-top:10px"><tbody>${items.map(i => `<tr><td class="small muted" style="white-space:nowrap">${new Date(i.at).toLocaleDateString()}</td><td>${esc(i.note)}</td></tr>`).join('') || '<tr><td class="empty">Nothing logged yet</td></tr>'}</tbody></table></div>`;
  document.getElementById('lg').onsubmit = async e => { e.preventDefault(); const n = new FormData(e.target).get('note').trim(); if (!n) return; await q(sb.from('activity').insert({ site_id: site.id, note: n })); route(); };
}

// ---------- all leads ----------
async function leadsPage() {
  const [leads, sites] = await Promise.all([q(sb.from('leads').select('*').order('created_at', { ascending: false }).limit(300)), q(sb.from('sites').select('id,name'))]);
  const byId = Object.fromEntries(sites.map(s => [s.id, s]));
  $app.innerHTML = `<h1>All leads</h1><div class="card">${leadsTable(leads, true, byId)}</div>`;
  wireLeadStatus($app);
}

// ---------- renters ----------
async function rentersPage() {
  const [renters, sites] = await Promise.all([q(sb.from('renters').select('*').order('name')), q(sb.from('sites').select('id,name,renter_id'))]);
  $app.innerHTML = `<h1>Renters & client contacts</h1><div class="card"><div class="tablewrap"><table><thead><tr><th>Name</th><th>Email</th><th>Phone</th><th>Sites</th><th class="n">$/mo</th><th>Active</th></tr></thead><tbody>
  ${renters.map(r => `<tr><td><b>${esc(r.name)}</b>${r.company ? `<div class="small muted">${esc(r.company)}</div>` : ''}</td>
   <td><input data-r="${r.id}" data-f="email" value="${esc(r.email || '')}"></td><td><input data-r="${r.id}" data-f="phone" value="${esc(r.phone || '')}"></td>
   <td class="small">${sites.filter(s => s.renter_id === r.id).map(s => `<a href="#/site/${s.id}/renter">${esc(s.name)}</a>`).join(', ') || '–'}</td>
   <td class="n"><input data-r="${r.id}" data-f="monthly_price" type="number" style="width:90px" value="${r.monthly_price ?? ''}"></td>
   <td><input type="checkbox" data-r="${r.id}" data-f="active" ${r.active ? 'checked' : ''} style="width:auto"></td></tr>`).join('') || '<tr><td colspan="6" class="empty">No renters yet. Assign one from a site\'s Renter tab.</td></tr>'}
  </tbody></table></div><p class="muted small">Changes save automatically. Changing an email here changes where that person's leads go on every site they rent.</p></div>`;
  $app.querySelectorAll('input[data-r]').forEach(i => i.onchange = async () => {
    const v = i.type === 'checkbox' ? i.checked : (i.value.trim() === '' ? null : (i.type === 'number' ? +i.value : i.value.trim()));
    await q(sb.from('renters').update({ [i.dataset.f]: v }).eq('id', i.dataset.r)); toast('Saved');
  });
}

// ---------- add site ----------
async function addSite() {
  $app.innerHTML = `<h1>Add a site</h1><div class="card"><form class="f" id="af">
  <label>Domain<input name="domain" required placeholder="example.com"></label>
  <label>Site name<input name="name" placeholder="Burleson Foundation Experts"></label>
  <label>Type<select name="kind"><option value="owned">owned (we rent it out)</option><option value="client">client</option></select></label>
  <label>Status<select name="status"><option>building</option><option>live</option><option>research</option></select></label>
  <label>Niche<input name="niche" placeholder="Foundation repair"></label><label>City<input name="city"></label><label>State<input name="state"></label>
  <label>Phone on site<input name="phone"></label>
  <label>Analytics property ID (optional)<input name="ga4_property" placeholder="numbers only"></label>
  <label>Bing site URL (optional)<input name="bing_site" placeholder="https://www.example.com/"></label>
  <label>Copy leads to<input name="lead_cc" value="israelhockey2021@gmail.com"></label>
  <div style="align-self:end"><button>Add site</button></div></form>
  <div class="note" style="margin-top:12px"><b>To connect data:</b> add the dashboard's Google address as a user on the site's Search Console property (Restricted is enough) and as a Viewer in its Analytics property. Search Console is matched to the domain automatically on the next refresh.<br><br>
  <b>To send leads here:</b> point the site's form at<br><code style="word-break:break-all">${SB_URL}/functions/v1/lead-intake</code><br>with JSON fields <code>site, name, phone, email, zip, issue, page</code>.</div></div>`;
  document.getElementById('af').onsubmit = async e => {
    e.preventDefault(); const f = Object.fromEntries(new FormData(e.target));
    Object.keys(f).forEach(k => { if (f[k] === '') f[k] = null; });
    f.domain = f.domain.toLowerCase().replace(/^https?:\/\//, '').replace(/^www\./, '').replace(/\/.*$/, '');
    const [s] = await q(sb.from('sites').insert(f).select());
    await q(sb.from('activity').insert({ site_id: s.id, note: 'Site added to dashboard' }));
    location.hash = '#/site/' + s.id + '/launch';
  };
}

// ---------- niches ----------
async function nichesPage() {
  const rows = await q(sb.from('niches').select('*').order('score', { ascending: false, nullsFirst: false }));
  $app.innerHTML = `<h1>Niche research</h1>
  <div class="card"><p class="muted small" style="margin-top:0">Ideas for the next lead sites. Score = monthly searches × cost per click ÷ 10, adjusted by how beatable the current results are (Easy ×1.5, Medium ×1, Hard ×0.5).</p>
  <div class="tablewrap"><table><thead><tr><th>City</th><th>Niche</th><th>Main keyword</th><th class="n">Searches/mo</th><th class="n">CPC $</th><th>Competition</th><th class="n">Job value $</th><th class="n">Score</th><th>Status</th></tr></thead><tbody>
  ${rows.map(r => `<tr><td>${esc(r.city)}</td><td><b>${esc(r.niche)}</b>${r.notes ? `<div class="small muted">${esc(r.notes)}</div>` : ''}</td><td class="small">${esc(r.keyword || '')}</td><td class="n">${num(r.monthly_searches)}</td><td class="n">${r.cpc ?? '–'}</td><td>${esc(r.competition || '')}</td><td class="n">${num(r.avg_job_value)}</td><td class="n"><b>${r.score ?? '–'}</b></td>
   <td><select data-n="${r.id}">${['idea', 'researching', 'building', 'live', 'rejected'].map(s => `<option ${s === r.status ? 'selected' : ''}>${s}</option>`).join('')}</select></td></tr>`).join('') || '<tr><td colspan="9" class="empty">No niches yet</td></tr>'}
  </tbody></table></div></div>
  <div class="card"><h2 style="margin-top:0">Add a niche</h2><form class="f" id="nf">
  <label>City<input name="city" required value="Burleson, TX"></label><label>Niche<input name="niche" required placeholder="Roofing"></label><label>Main keyword<input name="keyword" placeholder="roof repair burleson"></label>
  <label>Monthly searches<input name="monthly_searches" type="number"></label><label>Cost per click ($)<input name="cpc" type="number" step="0.01"></label>
  <label>How beatable is page 1?<select name="competition"><option>Easy</option><option selected>Medium</option><option>Hard</option></select></label>
  <label>Typical job value ($)<input name="avg_job_value" type="number"></label><label style="grid-column:1/-1">Notes<input name="notes"></label><div><button>Add</button></div></form></div>`;
  $app.querySelectorAll('select[data-n]').forEach(s => s.onchange = async () => { await q(sb.from('niches').update({ status: s.value }).eq('id', s.dataset.n)); toast('Saved'); });
  document.getElementById('nf').onsubmit = async e => {
    e.preventDefault(); const f = Object.fromEntries(new FormData(e.target));
    Object.keys(f).forEach(k => { if (f[k] === '') f[k] = null; });
    const m = { Easy: 1.5, Medium: 1, Hard: 0.5 }[f.competition] || 1;
    if (f.monthly_searches && f.cpc) f.score = Math.round((+f.monthly_searches * +f.cpc / 10) * m);
    await q(sb.from('niches').insert(f)); toast('Added'); route();
  };
}

route();
