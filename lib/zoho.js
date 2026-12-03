// Zoho integration: supports Zoho Bigin (Contacts + Pipeline deals) and Zoho CRM (Leads).
// OAuth 2.0 refresh-token flow. Bigin API v2: https://www.bigin.com/developer/docs/apis/v2/
const PRODUCTS = {
  bigin: { label: 'Zoho Bigin', base: '/bigin/v2', scopes: 'ZohoBigin.modules.ALL,ZohoBigin.users.ALL,ZohoBigin.settings.ALL' },
  crm: { label: 'Zoho CRM', base: '/crm/v7', scopes: 'ZohoCRM.modules.leads.ALL,ZohoCRM.users.READ,ZohoCRM.settings.fields.READ' },
};
const DCS = { 'com.au': 'Australia', com: 'United States', eu: 'Europe', in: 'India', 'com.cn': 'China', jp: 'Japan', ca: 'Canada', sa: 'Saudi Arabia' };

let tokenCache = { token: null, exp: 0, key: '' };
let layoutCache = { key: '', layout: null };

const accountsHost = (dc) => `https://accounts.zoho.${dc}`;
const apiHost = (dc) => `https://www.zohoapis.${dc}`;
const prod = (cfg) => PRODUCTS[cfg.product] || PRODUCTS.bigin;
const configured = (cfg) => !!(cfg.clientId && cfg.clientSecret && cfg.refreshToken);

const net = (p) => p.catch((e) => { throw new Error('Could not reach Zoho (' + ((e.cause && e.cause.code) || e.message) + '). Check internet access and the data centre.'); });

function authorizeUrl(cfg, redirectUri, state) {
  const p = new URLSearchParams({ scope: prod(cfg).scopes, client_id: cfg.clientId, response_type: 'code', access_type: 'offline', prompt: 'consent', redirect_uri: redirectUri, state });
  return `${accountsHost(cfg.dc)}/oauth/v2/auth?${p}`;
}

async function exchangeCode(cfg, code, redirectUri, accountsServer) {
  let host = accountsHost(cfg.dc);
  if (accountsServer && /^https:\/\/accounts\.zoho\.[a-z.]+$/.test(accountsServer)) host = accountsServer;
  const p = new URLSearchParams({ grant_type: 'authorization_code', client_id: cfg.clientId, client_secret: cfg.clientSecret, redirect_uri: redirectUri, code });
  const r = await net(fetch(`${host}/oauth/v2/token`, { method: 'POST', body: p }));
  const j = await r.json();
  if (!j.refresh_token) throw new Error(j.error || 'Zoho did not return a refresh token');
  return { refreshToken: j.refresh_token, dc: host.replace('https://accounts.zoho.', '') };
}

async function accessToken(cfg) {
  const key = cfg.clientId + cfg.refreshToken + cfg.dc;
  if (tokenCache.token && tokenCache.key === key && Date.now() < tokenCache.exp) return tokenCache.token;
  const p = new URLSearchParams({ grant_type: 'refresh_token', client_id: cfg.clientId, client_secret: cfg.clientSecret, refresh_token: cfg.refreshToken });
  const r = await net(fetch(`${accountsHost(cfg.dc)}/oauth/v2/token`, { method: 'POST', body: p }));
  const j = await r.json();
  if (!j.access_token) throw new Error('Zoho token error: ' + (j.error || r.status));
  tokenCache = { token: j.access_token, exp: Date.now() + ((j.expires_in || 3600) - 120) * 1000, key };
  return j.access_token;
}

async function api(cfg, method, pathname, body) {
  const t = await accessToken(cfg);
  const r = await net(fetch(apiHost(cfg.dc) + prod(cfg).base + pathname, {
    method, headers: { Authorization: 'Zoho-oauthtoken ' + t, 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  }));
  const text = await r.text();
  let j = {}; try { j = text ? JSON.parse(text) : {}; } catch { j = { raw: text }; }
  if (!r.ok) {
    const d = j.data && j.data[0];
    throw new Error(`Zoho ${r.status}: ${(d && (d.message + (d.details && d.details.api_name ? ' (' + d.details.api_name + ')' : ''))) || j.message || j.code || text.slice(0, 200)}`);
  }
  return j;
}

async function testConnection(cfg) {
  const j = await api(cfg, 'GET', '/users?type=CurrentUser');
  const u = (j.users || [])[0] || {};
  return { name: u.full_name, email: u.email };
}

const LABELS = { state: 'Preferred state', budget: 'Budget', deposit: 'Deposit saved', timeframe: 'Timeframe', employment: 'Employment', homeType: 'Home interest', message: 'Message' };

function describe(lead) {
  const lines = [`EHA ref: ${lead.ref}`, `Website form: ${lead.source}`];
  for (const k of Object.keys(LABELS)) if (lead[k]) lines.push(`${LABELS[k]}: ${lead[k]}`);
  lines.push(`Marketing opt-in: ${lead.marketing ? 'Yes' : 'No'}`);
  if (lead.utm && Object.keys(lead.utm).length) lines.push('Campaign: ' + Object.entries(lead.utm).map(([k, v]) => `${k}=${v}`).join(', '));
  return lines.join('\n');
}
function splitName(name) {
  const parts = (name || '').trim().split(/\s+/);
  const last = parts.length > 1 ? parts.pop() : parts[0] || 'Unknown';
  return { first: parts.join(' ') || undefined, last };
}
const strip = (o) => (Object.keys(o).forEach((k) => (o[k] === undefined || o[k] === '') && delete o[k]), o);

function toCrmLead(lead, cfg) {
  const { first, last } = splitName(lead.name);
  return strip({ Last_Name: last, First_Name: first, Email: lead.email, Mobile: lead.phone, Lead_Source: cfg.leadSource || 'Website', Company: 'Individual', State: lead.state, Country: 'Australia', Description: describe(lead) });
}
function toBiginContact(lead) {
  const { first, last } = splitName(lead.name);
  return strip({ Last_Name: last, First_Name: first, Email: lead.email, Mobile: lead.phone, Mailing_State: lead.state && !/Other/.test(lead.state) ? lead.state : undefined, Mailing_Country: 'Australia', Description: describe(lead) });
}

// Find the Bigin pipeline (layout) by name so deals land in the right board.
async function biginPipeline(cfg) {
  const key = cfg.dc + cfg.clientId + (cfg.pipelineName || '');
  if (layoutCache.key === key) return layoutCache.layout;
  let layout = null;
  try {
    const j = await api(cfg, 'GET', '/settings/layouts?module=Pipelines');
    const ls = j.layouts || [];
    const want = (cfg.pipelineName || 'Sales Pipeline').toLowerCase();
    layout = ls.find((l) => (l.name || l.display_label || '').toLowerCase() === want) || ls[0] || null;
  } catch { layout = null; }
  layoutCache = { key, layout };
  return layout;
}

async function pushLead(cfg, lead) {
  if ((cfg.product || 'bigin') === 'crm') {
    const j = await api(cfg, 'POST', '/Leads/upsert', { data: [toCrmLead(lead, cfg)], duplicate_check_fields: ['Email'], trigger: ['workflow'] });
    const d = (j.data || [])[0] || {};
    if (d.status !== 'success') throw new Error(d.message || 'Zoho rejected the record');
    return { id: d.details && d.details.id, action: d.action };
  }
  // Bigin: upsert the Contact (by email), then create one Deal per lead.
  const j = await api(cfg, 'POST', '/Contacts/upsert', { data: [toBiginContact(lead)], duplicate_check_fields: ['Email'], trigger: ['workflow'] });
  const d = (j.data || [])[0] || {};
  if (d.status !== 'success') throw new Error(d.message || 'Bigin rejected the contact');
  const contactId = d.details && d.details.id;
  const out = { id: contactId, action: d.action, dealId: (lead.zoho && lead.zoho.dealId) || null, dealError: null };

  if (cfg.createDeal !== false && !out.dealId && contactId) {
    try {
      const close = new Date(Date.now() + 90 * 864e5).toISOString().slice(0, 10);
      const deal = strip({
        Deal_Name: `${lead.name} – ${lead.homeType || 'Website enquiry'} (${lead.ref})`,
        Sub_Pipeline: cfg.subPipeline || 'Sales Pipeline Standard',
        Stage: cfg.stage || 'Qualification',
        Closing_Date: close,
        Contact_Name: { id: contactId },
        Description: describe(lead),
      });
      const layout = await biginPipeline(cfg);
      if (layout && layout.id) deal.Pipeline = { id: layout.id, name: layout.name };
      const r = await api(cfg, 'POST', '/Pipelines', { data: [deal], trigger: ['workflow'] });
      const dd = (r.data || [])[0] || {};
      if (dd.status !== 'success') throw new Error(dd.message || 'Deal rejected');
      out.dealId = dd.details && dd.details.id;
    } catch (e) { out.dealError = e.message; }
  }
  return out;
}

module.exports = { DCS, PRODUCTS, configured, authorizeUrl, exchangeCode, testConnection, pushLead, reset: () => { tokenCache = { token: null, exp: 0, key: '' }; layoutCache = { key: '', layout: null }; } };