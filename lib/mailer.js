// Lead notification emails via SMTP (works with GoDaddy, Microsoft 365, Google Workspace, Zoho Mail…).
// Credentials come from environment variables only — never stored in the database.
const nodemailer = require('nodemailer');

const cfg = () => ({
  host: process.env.SMTP_HOST, port: +(process.env.SMTP_PORT || 587),
  user: process.env.SMTP_USER, pass: process.env.SMTP_PASS,
  from: process.env.MAIL_FROM || process.env.SMTP_USER,
});
const configured = () => { const c = cfg(); return !!(c.host && c.user && c.pass); };

let transport = null, tKey = '';
function getTransport() {
  const c = cfg(); const key = [c.host, c.port, c.user].join('|');
  if (!transport || key !== tKey) {
    transport = nodemailer.createTransport({ host: c.host, port: c.port, secure: c.port === 465, auth: { user: c.user, pass: c.pass }, connectionTimeout: 10000, greetingTimeout: 10000, socketTimeout: 15000 });
    tKey = key;
  }
  return transport;
}

const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
const ROWS = [['Name', 'name'], ['Email', 'email'], ['Mobile', 'phone'], ['Preferred state', 'state'], ['Budget', 'budget'], ['Deposit saved', 'deposit'], ['Timeframe', 'timeframe'], ['Employment', 'employment'], ['Interested in', 'homeType'], ['Message', 'message']];

async function sendLeadAlert(to, lead, adminUrl) {
  const rows = ROWS.filter(([, k]) => lead[k]).map(([l, k]) => `<tr><td style="padding:8px 12px;color:#5b6a61;width:150px;vertical-align:top">${l}</td><td style="padding:8px 12px;font-weight:600;white-space:pre-wrap">${esc(lead[k])}</td></tr>`).join('');
  const html = `<div style="font-family:Inter,Segoe UI,Arial,sans-serif;max-width:600px;margin:auto;border:1px solid #e1d9c6;border-radius:12px;overflow:hidden">
  <div style="background:#0c3a22;color:#fff;padding:20px 24px"><div style="color:#f3cf6b;font-size:12px;font-weight:800;letter-spacing:.12em">NEW WEBSITE LEAD · ${esc(lead.source.toUpperCase())}</div><div style="font-size:22px;font-weight:800;margin-top:6px">${esc(lead.name)}</div><div style="opacity:.8">${esc(lead.ref)} · score ${lead.score}/100</div></div>
  <table style="width:100%;border-collapse:collapse;font-size:14px">${rows}</table>
  <div style="padding:18px 24px;border-top:1px solid #e1d9c6"><a href="${esc(adminUrl)}" style="background:#e3b23c;color:#0c3a22;padding:11px 18px;border-radius:10px;text-decoration:none;font-weight:800">Open in EHA admin →</a>
  <p style="color:#5b6a61;font-size:12px;margin-top:14px">Marketing opt-in: ${lead.marketing ? 'Yes' : 'No'} · Consent given: ${lead.consent ? 'Yes' : 'No'}${lead.utm && Object.keys(lead.utm).length ? ' · Campaign: ' + esc(Object.values(lead.utm).join(' / ')) : ''}</p></div></div>`;
  const text = `New website lead (${lead.source}) ${lead.ref}\n\n` + ROWS.filter(([, k]) => lead[k]).map(([l, k]) => `${l}: ${lead[k]}`).join('\n') + `\n\nOpen: ${adminUrl}`;
  return getTransport().sendMail({
    from: `"EHA Website" <${cfg().from}>`, to, replyTo: lead.email ? `"${lead.name.replace(/"/g, '')}" <${lead.email}>` : undefined,
    subject: `New lead: ${lead.name} · ${lead.source === 'assessment' ? 'Free assessment' : lead.source[0].toUpperCase() + lead.source.slice(1)} (${lead.ref})`,
    text, html,
  });
}

async function sendTest(to) {
  return getTransport().sendMail({ from: `"EHA Website" <${cfg().from}>`, to, subject: 'EHA website: test email', text: 'Lead notification emails are working.' });
}

module.exports = { configured, sendLeadAlert, sendTest, info: () => { const c = cfg(); return { host: c.host || '', from: c.from || '' }; } };