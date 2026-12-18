import ApiError from '../utils/ApiError.js';
import {
  DEFAULT_BATCH,
  EVENT_ID_REGEX,
  MAX_BATCH,
  ACK_STATUSES,
  acknowledgeEvent,
  claimPendingEvents,
  recordDelivery,
  validateDeliveryReport,
} from '../services/automationEventStore.js';
import { afterPoll, receiveReport, reportLimiter } from '../services/monitoring/monitor.js';
import { afterPollReports } from '../services/reports/schedule.js';

/*
 * Automation API — called ONLY by n8n and the VM's health check, signed with N8N_INBOUND_SECRET (see middleware/automationAuth.js).
 * Not reachable with a customer or admin login.
 */

const eventIdParam = (req) => {
  const id = String(req.params.eventId || '').toLowerCase();
  if (!EVENT_ID_REGEX.test(id)) throw new ApiError(400, 'Invalid event id');
  return id;
};

// GET /api/automation/events/pending?limit=25
// Claims and returns events n8n may have missed. Claimed events are not returned again until the claim expires.
export const getPendingEvents = async (req, res) => {
  let limit = DEFAULT_BATCH;
  if (req.query.limit !== undefined) {
    limit = Number(req.query.limit);
    if (!Number.isInteger(limit) || limit < 1 || limit > MAX_BATCH) throw new ApiError(400, `limit must be a whole number from 1 to ${MAX_BATCH}`);
  }
  const result = await claimPendingEvents({ limit });
  res.json({ success: true, count: result.events.length, ...result });
  afterPoll(); // n8n is alive; looks for problems now and then (only while MONITORING_ENABLED is on)
  afterPollReports(); // makes and e-mails the business reports that are due (only while BUSINESS_REPORTS_ENABLED is on)
};

// POST /api/automation/monitoring/report — the VM's health check (deploy/azure/scripts/health.sh), docs/MONITORING.md
export const postHostReport = async (req, res) => {
  reportLimiter.hit('report');
  res.json({ success: true, ...(await receiveReport(req.body)) });
};

// POST /api/automation/events/:eventId/ack  body: { status: "completed" | "received" }
// "completed" = n8n's workflow finished (event -> sent). "received" = n8n has it, not finished yet (-> accepted).
// The status must be given explicitly: an empty ack is rejected, so acceptance is never mistaken for completion.
export const acknowledge = async (req, res) => {
  const eventId = eventIdParam(req);
  const status = typeof req.body?.status === 'string' ? req.body.status.trim().toLowerCase() : '';
  if (!ACK_STATUSES.includes(status)) throw new ApiError(400, `status must be one of: ${ACK_STATUSES.join(', ')}`, { status: 'required' });
  const result = await acknowledgeEvent(eventId, { status });
  res.json({ success: true, ...result });
};

// POST /api/automation/events/:eventId/delivery  body: { channel, status, providerMessageId?, error? }
export const reportDelivery = async (req, res) => {
  const eventId = eventIdParam(req);
  const { errors, data } = validateDeliveryReport(req.body);
  if (Object.keys(errors).length) throw new ApiError(400, Object.values(errors)[0], errors);
  const result = await recordDelivery(eventId, data);
  res.json({ success: true, ...result });
};
