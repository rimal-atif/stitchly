import AuditLog from '../../models/AuditLog.js';
import AutomationEvent from '../../models/AutomationEvent.js';
import SystemAlert from '../../models/SystemAlert.js';
import { MONITORING_RULES, monitoringSettings } from '../../config/monitoring.js';
import { EVENT_NAMES } from '../automationHealthService.js';
import { getOrderById } from '../orderAdminService.js';
import { cancellationNotice } from '../orderNotificationService.js';
import { CONTAINERS, WORKFLOWS, duration, finding } from './signals.js';

/*
 * Reads only. A detector returns { findings, covers }: covers(alert) says whether this check was able to see the alert's
 * problem, so "not found" may close it. Whatever a check could not look at stays as it is.
 * Every query has a limit and a time limit.
 */
const LIMIT = 200;
const QUERY_MS = 5000;
const WAITING = ['pending', 'accepted', 'processing'];

// ---------------------------------------------------------------- Admin Assistant
const ACTIONS = {
  update_order_status: 'An order status change',
  update_shipping: 'A change of courier details',
  retry_order_verification: 'A new order check',
  approve_review: 'Approving a review',
  hide_review: 'Hiding a review',
  close_alert: 'Closing an alert',
  change_stock: 'A stock change',
  activate_product: 'Activating a product',
  deactivate_product: 'Deactivating a product',
  activate_category: 'Activating a category',
  deactivate_category: 'Deactivating a category',
  change_price: 'A price change',
  cancel_order: 'An order cancellation',
};
const PAGES = { order: ['/admin/orders/', 'Open the order'], product: ['/admin/products/', 'Open the product'] };

/** A partly completed cancellation is fine again once its stock and its e-mail event are complete */
const recovered = async (log) => {
  if (log.action !== 'assistant.cancel_order') return false;
  const order = await getOrderById(log.targetId).catch(() => null);
  return Boolean(order) && order.orderStatus === 'Cancelled' && order.restock?.status === 'done' && (await cancellationNotice(order)) !== 'missing';
};

const assistantFindings = async (now) => {
  const { stuckActionMs } = monitoringSettings();
  // Records that already have an alert are looked at again, however old they are
  const known = (await SystemAlert.find({ ongoing: true, signal: /^assistant\./ }).select('subject').limit(LIMIT).lean()).map((a) => a.subject);
  const fields = 'action outcome targetType targetId targetLabel details.action details.result details.cause details.after createdAt';
  const recent = {
    createdAt: { $gte: new Date(now - MONITORING_RULES.historyMs) },
    action: { $in: [...Object.keys(ACTIONS).map((a) => `assistant.${a}`), 'assistant.action_rejected'] },
    $or: [{ outcome: 'started' }, { outcome: 'failed', 'details.result': 'unverified' }, { outcome: 'failed', 'details.cause': 'error' }],
  };
  const [fresh, old] = await Promise.all([
    AuditLog.find(recent).sort({ createdAt: -1 }).limit(LIMIT).select(fields).maxTimeMS(QUERY_MS).lean(),
    AuditLog.find({ _id: { $in: known } }).select(fields).maxTimeMS(QUERY_MS).lean(),
  ]);
  const logs = [...new Map([...fresh, ...old].map((l) => [String(l._id), l])).values()];
  const findings = [];
  for (const log of logs) {
    const name = log.action === 'assistant.action_rejected' ? log.details?.action : log.action.slice('assistant.'.length);
    // (the label of a review or an alert can contain a customer's words, so only these three are named)
    const label = ['order', 'product', 'category'].includes(log.targetType) && log.targetLabel ? log.targetLabel : `one ${log.targetType || 'record'}`;
    const page = PAGES[log.targetType];
    const data = { subject: String(log._id), action: ACTIONS[name] || 'A change', label, cancel: name === 'cancel_order', ...(page ? { reference: { to: page[0] + log.targetId, label: page[1] } } : {}) };
    if (log.outcome === 'started') {
      if (now - log.createdAt.getTime() > stuckActionMs) findings.push(finding('assistant.unfinished', data));
    } else if (log.outcome === 'failed' && log.details?.result === 'unverified') {
      if (await recovered(log)) continue;
      const after = log.details.after || {};
      const open = data.cancel ? [after.stock !== 'done' && 'returning its stock', after.notification === 'missing' && 'queueing the cancellation e-mail'].filter(Boolean).join(' and ') : '';
      findings.push(finding('assistant.incomplete', { ...data, open }));
    } else if (log.outcome === 'failed' && log.details?.cause === 'error') findings.push(finding('assistant.failed', data));
  }
  const seen = new Set(logs.map((l) => String(l._id)));
  return { findings, covers: (a) => a.signal.startsWith('assistant.') && seen.has(a.subject) };
};

// ---------------------------------------------------------------- notification events
const ordersOf = (events) => {
  const numbers = [...new Set(events.map((e) => e.payload?.order?.orderNumber || e.payload?.orderNumber).filter(Boolean))];
  if (!numbers.length) return '';
  return ` (${numbers.slice(0, 5).join(', ')}${numbers.length > 5 ? ` and ${numbers.length - 5} more` : ''})`;
};
const dayOf = (date) => new Date(date).toISOString().slice(0, 10);
const FIELDS = 'type status attempts createdAt lastAttemptAt deliveries.email payload.order.orderNumber payload.orderNumber';

const byTypeAndDay = (signal, events, at) => {
  const groups = new Map();
  for (const e of events) {
    const key = `${e.type}:${dayOf(at(e))}`;
    groups.set(key, [...(groups.get(key) || []), e]);
  }
  return [...groups].map(([subject, list]) => {
    const type = subject.slice(0, -11);
    const inventory = type.startsWith('inventory.');
    return finding(signal, { subject, size: list.length, typeLabel: EVENT_NAMES[type] || 'Other', dayLabel: subject.slice(-10), orders: ordersOf(list), inventory, ...(inventory ? { severity: 'medium' } : {}) });
  });
};

const notificationFindings = async (now, pollingSince) => {
  const { stuckEventMs, eventAttempts } = monitoringSettings();
  const since = new Date(now - MONITORING_RULES.historyMs);
  const find = (filter, sort) => AutomationEvent.find(filter).sort(sort).limit(LIMIT).select(FIELDS).maxTimeMS(QUERY_MS).lean();
  const [waiting, failed, bounced] = await Promise.all([
    find({ status: { $in: WAITING } }, { createdAt: 1 }),
    find({ status: 'failed' }, { createdAt: -1 }),
    find({ type: { $in: Object.keys(EVENT_NAMES) }, createdAt: { $gte: since }, status: 'sent', 'deliveries.email.status': 'failed' }, { createdAt: -1 }),
  ]);
  const findings = [];
  // While n8n did not poll, nothing could be sent: that has its own alert, and the backlog gets its normal time afterwards
  const waited = (e) => now - Math.max(e.createdAt.getTime(), pollingSince);
  const stuck = waiting.filter((e) => waited(e) > stuckEventMs);
  if (stuck.length) {
    const longest = Math.max(...stuck.map(waited));
    findings.push(finding('notifications.stuck', { size: stuck.length, waited: duration(longest), orders: ordersOf(stuck), severity: longest > 4 * stuckEventMs ? 'high' : 'medium' }));
  }
  const retrying = waiting.filter((e) => e.attempts >= eventAttempts && !stuck.includes(e));
  if (retrying.length) findings.push(finding('notifications.retrying', { size: retrying.length, attempts: eventAttempts, orders: ordersOf(retrying) }));
  findings.push(...byTypeAndDay('notifications.failed', failed, (e) => e.lastAttemptAt || e.createdAt));
  findings.push(...byTypeAndDay('notifications.email_failed', bounced, (e) => e.createdAt));
  return {
    findings,
    covers: (a) =>
      ['notifications.stuck', 'notifications.retrying'].includes(a.signal) ||
      (a.signal === 'notifications.failed' && failed.length < LIMIT) ||
      (a.signal === 'notifications.email_failed' && bounced.length < LIMIT && a.subject.slice(-10) > dayOf(since)),
  };
};

/** Stitchly's own records, and whether the VM still reports. Runs after n8n's poll. */
export const checkOwnRecords = async ({ now, pollingSince, lastReportAt, startedAt }) => {
  const parts = [await assistantFindings(now), await notificationFindings(now, pollingSince)];
  const silentFor = now - Math.max(lastReportAt || 0, startedAt);
  const silent = silentFor > monitoringSettings().hostTimeoutMs ? [finding('host.silent', { since: duration(silentFor) })] : [];
  return { findings: [...parts.flatMap((p) => p.findings), ...silent], covers: (a) => a.signal === 'host.silent' || parts.some((p) => p.covers(a)) };
};

// ---------------------------------------------------------------- the VM's report
export const checkReport = (report, { now, lastPollAt, startedAt }) => {
  const s = monitoringSettings();
  const findings = [];
  for (const { code, subject } of report.problems) {
    findings.push(finding(`infra.${code}`, { subject, ...(code === 'container_down' ? { severity: CONTAINERS[subject][0] } : {}) }));
  }
  if (report.disk !== null && report.disk >= s.diskWarning) findings.push(finding('infra.disk', { percent: report.disk, severity: report.disk >= s.diskCritical ? 'critical' : 'medium' }));
  if (report.certDays !== null && report.certDays < MONITORING_RULES.certificateDays) findings.push(finding('infra.certificate', { days: report.certDays, severity: report.certDays < 5 ? 'critical' : 'medium' }));

  const n8nDown = report.problems.some((p) => p.code === 'container_down' && p.subject === 'n8n');
  const silentFor = now - Math.max(lastPollAt || 0, startedAt);
  if (!n8nDown && silentFor > s.pollerTimeoutMs) findings.push(finding('n8n.poller', { since: duration(silentFor), severity: silentFor > 3 * s.pollerTimeoutMs ? 'critical' : 'high' }));
  for (const [key, w] of Object.entries(report.workflows || {})) {
    if (!w.active) findings.push(finding('n8n.workflow_disabled', { subject: key, severity: WORKFLOWS[key][1] }));
    if (w.failures >= s.workflowFailures) findings.push(finding('n8n.workflow_failing', { subject: key, size: w.failures }));
  }

  const b = report.backup;
  if (b) {
    const age = b.lastGoodAt ? now - b.lastGoodAt : null;
    if (age === null || age > s.backupAgeMs) findings.push(finding('backup.overdue', { age: age === null ? '' : duration(age), severity: age === null || age > 2 * s.backupAgeMs ? 'critical' : 'high' }));
    if (b.newest !== 'ok') findings.push(finding('backup.failed', { state: b.newest }));
    const tested = b.restoreTestedAt ? now - b.restoreTestedAt : null;
    if (tested === null || tested > s.restoreTestMs) findings.push(finding('backup.restore_test', { age: tested === null ? '' : duration(tested) }));
  }

  // What the report did not contain is unknown: it neither raises nor closes an alert
  const covers = (a) => {
    if (a.signal.startsWith('backup.')) return Boolean(b);
    if (a.signal.startsWith('n8n.workflow')) return Boolean(report.workflows?.[a.subject]);
    if (a.signal === 'infra.disk') return report.disk !== null;
    if (a.signal === 'infra.certificate') return report.certDays !== null;
    return a.signal.startsWith('infra.') || a.signal === 'n8n.poller';
  };
  return { findings, covers };
};
