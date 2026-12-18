import SystemAlert from '../../models/SystemAlert.js';
import MonitoringState from '../../models/MonitoringState.js';
import { alertMail, MONITORING_RULES, monitoringSettings } from '../../config/monitoring.js';
import { rankOf } from './signals.js';

/*
 * One e-mail to the shop's own alert address with everything that is new (docs/MONITORING.md, "E-mails to the admin").
 * Every alert is claimed with one conditional write before anything is sent, so two checks at once send one e-mail, and an
 * attempt that breaks off is not repeated before its waiting time.
 */
const MIN = 60e3;
const HOUR = 60 * MIN;
const MAX_ALERTS = 20; // in one e-mail
const MAX_FAILURES = 5;
const MEDIUM = rankOf('medium');
const HIGH = rankOf('high');
const CRITICAL = rankOf('critical');
const LAST_CREDITS = 20; // of the day's e-mails; never used for alerts
const NAMES = { low: 'Low', medium: 'Medium', high: 'High', critical: 'Critical' };

/** Why the admin should hear about this alert now, or '' */
export const reasonToTell = (a, now) => {
  const m = a.mail || {};
  if (a.status !== 'open' || !a.ongoing || a.rank < MEDIUM || (m.failures || 0) >= MAX_FAILURES) return '';
  if (m.nextAt && m.nextAt.getTime() > now) return '';
  if (!m.sentAt) return a.recurrence ? 'happened before' : 'new';
  if (a.rank > m.rank) return 'more serious now';
  const sinceMail = now - m.sentAt.getTime();
  if (m.again) return sinceMail >= MONITORING_RULES.reopenMs ? 'is back' : '';
  return a.rank >= HIGH && !a.acknowledgedAt && sinceMail >= monitoringSettings().reminderMs ? 'still there' : '';
};

export const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const when = (d) => `${new Date(d).toLocaleString('en-GB', { timeZone: 'Asia/Karachi', day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' })} (Pakistan time)`;

export const buildMail = (items, { to, from }) => {
  const site = String(process.env.CLIENT_URL || 'http://localhost:5173').split(',')[0].trim().replace(/\/+$/, '');
  const link = `${site}/admin/automation?tab=attention&source=system`;
  const top = items[0].alert;
  const rows = items.map(({ alert: a, reason }) => ({ head: `${NAMES[a.severity]}: ${a.title}`, reason, text: `${a.what} ${a.why}`, action: a.action, since: when(a.firstDetectedAt) }));
  return {
    sender: { name: 'Stitchly monitor', email: from },
    to: [{ email: to }],
    subject: `[Stitchly] ${items.length === 1 ? `${NAMES[top.severity]}: ${top.title}` : `${items.length} alerts, most serious: ${top.title}`}`.slice(0, 200),
    textContent: `${rows.map((r) => `${r.head} (${r.reason})\n${r.text}\nWhat to do: ${r.action}\nFirst seen: ${r.since}`).join('\n\n')}\n\nAll alerts: ${link}`,
    htmlContent: [
      '<div style="font-family:Arial,sans-serif;color:#33251f;max-width:600px"><h2 style="color:#6b422f">Stitchly needs your attention</h2>',
      ...rows.map((r) => [
        '<div style="border:1px solid #eadfd3;border-radius:8px;padding:14px 16px;margin:0 0 12px">',
        `<p style="margin:0 0 6px"><b>${esc(r.head)}</b> <span style="color:#6a574a">(${esc(r.reason)})</span></p>`,
        `<p style="margin:0 0 6px">${esc(r.text)}</p>`,
        `<p style="margin:0 0 6px"><b>What to do:</b> ${esc(r.action)}</p>`,
        `<p style="margin:0;font-size:12px;color:#6a574a">First seen: ${esc(r.since)}</p></div>`,
      ].join('')),
      `<p><a href="${esc(link)}" style="color:#6b422f">See all alerts</a></p></div>`,
    ].join(''),
    tags: ['stitchly', 'monitoring'],
  };
};

export const brevo = (mail, path, body) =>
  fetch(`${mail.base}${path}`, {
    method: body ? 'POST' : 'GET',
    headers: { 'api-key': mail.key, accept: 'application/json', ...(body ? { 'content-type': 'application/json' } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}),
    signal: AbortSignal.timeout(10000),
  });

/** E-mails left today on the plan, or null when Brevo does not say */
export const creditsLeft = async (mail) => {
  try {
    const res = await brevo(mail, '/account');
    const plan = res.ok && (await res.json()).plan?.find((p) => p.creditsType === 'sendLimit');
    return plan && Number.isFinite(plan.credits) ? plan.credits : null;
  } catch {
    return null;
  }
};

/** Uses one of today's alert e-mails; false when there is none left */
const takeOne = async (limit, now) => {
  const day = new Date(now).toISOString().slice(0, 10);
  await MonitoringState.updateOne({ _id: 'main', mailDay: { $ne: day } }, { $set: { mailDay: day, mailCount: 0 } });
  return (await MonitoringState.updateOne({ _id: 'main', mailDay: day, mailCount: { $lt: limit } }, { $inc: { mailCount: 1 } })).modifiedCount === 1;
};

const send = async (mail, items, now) => {
  const critical = items[0].alert.rank === CRITICAL;
  const { emailDailyLimit, emailReserve } = monitoringSettings();
  const credits = await creditsLeft(mail);
  if (credits !== null && credits <= (critical ? LAST_CREDITS : emailReserve)) return { status: 'skipped', error: "Today's remaining e-mails are kept for customers" };
  if (!(await takeOne(critical ? 2 * emailDailyLimit : emailDailyLimit, now))) return { status: 'skipped', error: 'Daily limit of alert e-mails reached' };
  try {
    const res = await brevo(mail, '/smtp/email', buildMail(items, mail));
    if (res.ok) return { status: 'sent', error: '' };
    const { code } = await res.json().catch(() => ({}));
    if (res.status === 402 || code === 'not_enough_credits') return { status: 'skipped', error: 'The daily Brevo limit is reached' };
    return { status: 'failed', error: `Brevo answered ${res.status}` };
  } catch (err) {
    return { status: 'failed', error: err?.name === 'TimeoutError' ? 'Brevo did not answer in time' : 'Brevo could not be reached' };
  }
};

/** Tells the admin about everything that is due. @returns how many alerts were in the e-mail */
export const notifyAdmin = async (now) => {
  const open = await SystemAlert.find({ status: 'open', ongoing: true, rank: { $gte: MEDIUM } }).sort({ rank: -1, firstDetectedAt: 1 }).limit(200).lean();
  const items = [];
  for (const alert of open) {
    const reason = reasonToTell(alert, now);
    if (!reason || items.length >= MAX_ALERTS) continue;
    const { nextAt, sentAt, failures } = alert.mail;
    const wait = [30 * MIN, 2 * HOUR][failures] ?? 24 * HOUR;
    const claim = await SystemAlert.updateOne({ _id: alert._id, status: 'open', 'mail.nextAt': nextAt, 'mail.sentAt': sentAt, 'mail.failures': failures }, { $set: { 'mail.status': 'sending', 'mail.nextAt': new Date(now + wait) } });
    if (claim.modifiedCount) items.push({ alert, reason });
  }
  if (!items.length) return 0;

  const mail = alertMail();
  const out = mail.configured ? await send(mail, items, now) : { status: 'failed', error: 'No alert address is configured' };
  for (const { alert } of items) {
    const result = {
      sent: { 'mail.sentAt': new Date(now), 'mail.rank': alert.rank, 'mail.again': false, 'mail.nextAt': null, 'mail.failures': 0, 'mail.sent': alert.mail.sent + 1 },
      skipped: { 'mail.nextAt': new Date(now + 6 * HOUR) },
      failed: { 'mail.failures': alert.mail.failures + 1 },
    }[out.status];
    await SystemAlert.updateOne({ _id: alert._id }, { $set: { ...result, 'mail.status': out.status, 'mail.error': out.error } });
  }
  if (out.status !== 'sent') console.warn(`[monitoring] alert e-mail not sent: ${out.error}`);
  return out.status === 'sent' ? items.length : 0;
};
