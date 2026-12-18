import { useState } from 'react';
import { Link } from '@tanstack/react-router';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import Icon from './Icon.jsx';
import Notice from './Notice.jsx';
import Pagination from './Pagination.jsx';
import { useSystemAlertMutation } from '../../hooks/useAdminMutations.js';
import { getErrorMessage, getSystemAlerts } from '../../services/api.js';
import { formatDateTime } from '../../utils/format.js';

/*
 * Admin → Automation → Needs attention → System: failures of the automations, the server and its backups. The server detects,
 * groups and closes them (server/docs/MONITORING.md); this page only shows them and lets an admin acknowledge or close one.
 */
const SEVERITIES = { critical: 'Critical', high: 'High', medium: 'Medium', low: 'Low' };
const CATEGORIES = {
  assistant: 'Admin Assistant',
  automation: 'n8n automation',
  notifications: 'Customer notifications',
  backup: 'Backups',
  infrastructure: 'Server and services',
};
const MAIL = {
  sent: (m) => `Sent ${formatDateTime(m.sentAt)}${m.sent > 1 ? ` (${m.sent} times)` : ''}`,
  failed: (m) => `Not sent: ${m.error}`,
  skipped: (m) => `Not sent: ${m.error}`,
  sending: () => 'Being sent',
  host: () => 'Sent by the server itself if possible',
  none: () => 'None',
};
const DONE = { resolved: 'Resolved', dismissed: 'Dismissed' };

function SystemAlertCard({ alert, onNotice }) {
  const update = useSystemAlertMutation();
  const [note, setNote] = useState('');
  const act = (action) =>
    update.mutate(
      { id: alert.id, action, note: note.trim() },
      {
        onSuccess: (res) => onNotice({ type: 'success', message: `${res.message}.` }),
        onError: (err) => onNotice({ type: 'error', message: getErrorMessage(err, 'Could not update the alert.') }),
      }
    );
  const open = alert.status === 'open';
  const [path, query = ''] = (alert.reference?.to || '').split('?');
  return (
    <article className={`auto-alert auto-alert--${alert.severity}`}>
      <header className="auto-alert__head">
        <span className={`auto-priority auto-priority--${alert.severity}`}>{SEVERITIES[alert.severity]}</span>
        <h3>{alert.title}</h3>
        {!open && <span className="flag">{alert.status.replace('_', ' ')}</span>}
      </header>
      <dl className="auto-alert__facts">
        <div>
          <dt>Category</dt>
          <dd>{CATEGORIES[alert.category]}</dd>
        </div>
        <div>
          <dt>First detected</dt>
          <dd>{formatDateTime(alert.firstDetectedAt)}</dd>
        </div>
        <div>
          <dt>Last detected</dt>
          <dd>{formatDateTime(alert.lastDetectedAt)}</dd>
        </div>
        <div>
          <dt>Seen in</dt>
          <dd>
            {alert.occurrences} {alert.occurrences === 1 ? 'check' : 'checks'}
          </dd>
        </div>
        <div>
          <dt>E-mail to admin</dt>
          <dd>{alert.mail.status === 'sent' || !alert.mail.sentAt ? MAIL[alert.mail.status](alert.mail) : `${MAIL.sent(alert.mail)}. Last attempt: ${MAIL[alert.mail.status](alert.mail)}`}</dd>
        </div>
        {alert.reference && (
          <div>
            <dt>Record</dt>
            <dd>
              <Link to={path} search={Object.fromEntries(new URLSearchParams(query))}>
                {alert.reference.label}
              </Link>
            </dd>
          </div>
        )}
      </dl>
      <p className="auto-alert__reason">
        <strong>What happened: </strong>
        {alert.what}
      </p>
      <p className="auto-alert__reason">
        <strong>Why it matters: </strong>
        {alert.why}
      </p>
      <p className="auto-alert__action">
        <strong>Recommended: </strong>
        {alert.recommendedAction}
      </p>
      {alert.recurrence > 0 && <p className="auto-meta">This happened before ({alert.recurrence} earlier {alert.recurrence === 1 ? 'incident' : 'incidents'}).</p>}
      {open ? (
        <>
          {alert.acknowledgedAt && (
            <p className="auto-meta">
              Acknowledged by {alert.acknowledgedByName} on {formatDateTime(alert.acknowledgedAt)}. No more reminders.
            </p>
          )}
          <div className="auto-alert__controls">
            <input type="text" value={note} maxLength={300} onChange={(e) => setNote(e.target.value)} placeholder="Note (optional)" aria-label={`Note for: ${alert.title}`} />
            <button type="button" className="btn btn--primary btn--sm btn--solid" onClick={() => act('resolve')} disabled={update.isPending}>
              Mark resolved
            </button>
            {!alert.acknowledgedAt && (
              <button type="button" className="btn btn--ghost btn--sm" onClick={() => act('acknowledge')} disabled={update.isPending}>
                Acknowledge
              </button>
            )}
            <button type="button" className="btn btn--ghost btn--sm" onClick={() => act('dismiss')} disabled={update.isPending}>
              Dismiss
            </button>
          </div>
        </>
      ) : (
        <p className="auto-meta">
          {alert.status === 'auto_resolved' ? 'Closed automatically' : `${DONE[alert.status]} by ${alert.closedByName || 'an admin'}`}
          {alert.closedAt ? ` on ${formatDateTime(alert.closedAt)}` : ''}
          {alert.closingNote ? ` — ${alert.closingNote}` : ''}
          {alert.stillDetected ? '. The problem was still detected at the last check.' : ''}
        </p>
      )}
    </article>
  );
}

const statusLine = (m) => {
  if (!m.enabled) return 'Monitoring is switched off: no new problems are detected. Existing alerts can still be closed.';
  const heard = (at) => (at ? formatDateTime(at) : 'not yet');
  return `Monitoring is on. n8n last heard: ${heard(m.lastPollAt)} · server check: ${heard(m.lastReportAt)}`;
};

function SystemAlerts() {
  const [filters, setFilters] = useState({ status: 'open', severity: '', category: '', page: 1 });
  const [notice, setNotice] = useState(null);
  const params = { status: filters.status, severity: filters.severity || undefined, category: filters.category || undefined, page: filters.page, limit: 10 };
  const q = useQuery({ queryKey: ['admin', 'automation', 'system-alerts', params], queryFn: () => getSystemAlerts(params), placeholderData: keepPreviousData, refetchInterval: 60000 });
  const set = (patch) => setFilters((f) => ({ ...f, page: 1, ...patch }));
  const filtered = Boolean(filters.severity || filters.category);
  return (
    <>
      <Notice notice={notice} onClose={() => setNotice(null)} />
      <div className="panel panel--flush">
        <div className="filters">
          <select value={filters.status} onChange={(e) => set({ status: e.target.value })} aria-label="Alert status">
            <option value="open">Open</option>
            <option value="closed">Closed</option>
            <option value="all">All</option>
          </select>
          <select value={filters.severity} onChange={(e) => set({ severity: e.target.value })} aria-label="Severity">
            <option value="">All severities</option>
            {Object.entries(SEVERITIES).map(([key, label]) => (
              <option key={key} value={key}>
                {label}
              </option>
            ))}
          </select>
          <select value={filters.category} onChange={(e) => set({ category: e.target.value })} aria-label="Category">
            <option value="">All categories</option>
            {Object.entries(CATEGORIES).map(([key, label]) => (
              <option key={key} value={key}>
                {label}
              </option>
            ))}
          </select>
          <button type="button" className="btn btn--ghost btn--sm" onClick={() => q.refetch()} disabled={q.isFetching}>
            <Icon name="refresh" size={16} /> {q.isFetching ? 'Loading…' : 'Refresh'}
          </button>
          {q.data && <p className="auto-meta">{statusLine(q.data.monitoring)}</p>}
        </div>
        {q.isError && !q.data ? (
          <div className="empty-state">
            <p className="form-alert">{getErrorMessage(q.error, 'Could not load the system alerts.')}</p>
            <button type="button" className="btn btn--ghost btn--sm" onClick={() => q.refetch()}>
              Try again
            </button>
          </div>
        ) : !q.data ? (
          <div className="list-loading" role="status">
            <span className="admin-spinner" />
            <p>Loading system alerts…</p>
          </div>
        ) : q.data.alerts.length === 0 ? (
          <div className="empty-state">
            <span className="empty-state__icon">
              <Icon name="check" size={28} />
            </span>
            <h2>{filters.status === 'open' && !filtered ? 'No open system alerts' : 'No alerts here'}</h2>
            <p>Assistant actions, notifications, n8n workflows, backups and the server are covered here.</p>
          </div>
        ) : (
          <div className={`auto-alert-list ${q.isPlaceholderData ? 'is-refreshing' : ''}`}>
            {q.data.alerts.map((a) => (
              <SystemAlertCard key={a.id} alert={a} onNotice={setNotice} />
            ))}
            <Pagination page={q.data.pagination.page} pages={q.data.pagination.pages} total={q.data.pagination.total} limit={q.data.pagination.limit} onChange={(n) => setFilters((f) => ({ ...f, page: n }))} />
          </div>
        )}
      </div>
    </>
  );
}

export default SystemAlerts;
