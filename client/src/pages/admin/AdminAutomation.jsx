import { useState } from 'react';
import { Link } from '@tanstack/react-router';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import Icon from '../../components/admin/Icon.jsx';
import Notice from '../../components/admin/Notice.jsx';
import Pagination from '../../components/admin/Pagination.jsx';
import Toggle from '../../components/admin/Toggle.jsx';
import { ProductThumb } from '../../components/admin/ProductTable.jsx';
import BusinessReports from '../../components/admin/BusinessReports.jsx';
import SystemAlerts from '../../components/admin/SystemAlerts.jsx';
import useUrlFilters from '../../hooks/useUrlFilters.js';
import {
  useAutomationSettingsMutation,
  useCloseExceptionMutation,
  useVerifyPendingMutation,
} from '../../hooks/useAdminMutations.js';
import {
  explainOrderExceptionRequest,
  getAutomationAudit,
  getAutomationOverview,
  getAutomationSettings,
  getErrorMessage,
  getInventoryInsights,
  getOrderExceptions,
} from '../../services/api.js';
import { formatDate, formatDateTime, formatPKR } from '../../utils/format.js';

/*
 * Admin → Automation (Milestone 5): order verification & automatic confirmation, "needs attention" alerts,
 * inventory insights, activity (audit) and settings. Every number comes from the server; this page never
 * calculates stock, totals or risk itself.
 */
const TABS = [
  { key: 'overview', label: 'Overview' },
  { key: 'attention', label: 'Needs attention' },
  { key: 'inventory', label: 'Inventory insights' },
  { key: 'reports', label: 'Business reports' },
  { key: 'activity', label: 'Activity' },
  { key: 'settings', label: 'Settings' },
];
const DEFAULTS = { tab: 'overview', source: 'orders' };

const PRIORITY_TEXT = { high: 'High Priority', medium: 'Medium Priority', low: 'Low Priority', none: 'No action' };
const PriorityBadge = ({ priority }) => <span className={`auto-priority auto-priority--${priority}`}>{PRIORITY_TEXT[priority] || priority}</span>;

const ErrorState = ({ error, onRetry }) => (
  <div className="empty-state">
    <p className="form-alert">{getErrorMessage(error, 'Could not load this section.')}</p>
    <button type="button" className="btn btn--ghost btn--sm" onClick={onRetry}>
      Try again
    </button>
  </div>
);
const Loading = ({ text }) => (
  <div className="list-loading" role="status">
    <span className="admin-spinner" />
    <p>{text}</p>
  </div>
);
const Updated = ({ at, period }) => (
  <p className="auto-meta">
    {period && (
      <>
        Period: {formatDate(period.from)} – {formatDate(period.to)}
        {period.days ? ` (${period.days} days)` : ''} ·{' '}
      </>
    )}
    Last updated {at ? formatDateTime(at) : '—'}
  </p>
);

// ---------------------------------------------------------------- overview
function Overview({ goTo }) {
  const [range, setRange] = useState({ from: '', to: '' });
  const q = useQuery({ queryKey: ['admin', 'automation', 'overview', range], queryFn: () => getAutomationOverview(range), placeholderData: keepPreviousData });
  const [notice, setNotice] = useState(null);
  const backlog = useVerifyPendingMutation();
  if (q.isError && !q.data) return <ErrorState error={q.error} onRetry={() => q.refetch()} />;
  if (!q.data) return <Loading text="Loading automation overview…" />;
  const d = q.data;
  const cards = [
    { label: 'Confirmed automatically', value: d.orders.autoConfirmed, note: 'in the selected period', tab: 'activity' },
    { label: 'Orders needing review', value: d.orders.needsReview, note: 'failed the automatic checks', tab: 'attention', warn: d.orders.needsReview > 0 },
    { label: 'Verified, waiting for you', value: d.orders.verifiedAwaitingAdmin, note: 'passed — confirm manually', to: '/admin/orders' },
    { label: 'Awaiting verification', value: d.orders.awaitingVerification, note: 'Pending, not checked yet', to: '/admin/orders' },
    { label: 'Order alerts', value: d.alerts.openTotal, note: `${d.alerts.open.high} high · ${d.alerts.open.medium} medium · ${d.alerts.open.low} low`, tab: 'attention', warn: d.alerts.open.high > 0 },
    { label: 'System alerts', value: d.systemAlerts.total, note: `${d.systemAlerts.critical} critical · ${d.systemAlerts.high} high`, tab: 'attention', source: 'system', warn: d.systemAlerts.critical + d.systemAlerts.high > 0 },
    { label: 'Low stock', value: d.inventory.lowStock, note: 'active products', tab: 'inventory' },
    { label: 'Out of stock', value: d.inventory.outOfStock, note: 'active products', tab: 'inventory', warn: d.inventory.outOfStock > 0 },
    { label: 'Restock recommendations', value: d.inventory.restockRecommendations, note: `based on ${d.inventory.period.days} days of sales`, tab: 'inventory' },
  ];
  const runBacklog = () =>
    backlog.mutate(undefined, {
      onSuccess: (res) => setNotice({ type: 'success', message: `${res.result.processed} order(s) checked: ${res.result.confirmed} confirmed, ${res.result.passed} verified, ${res.result.failed} need review.` }),
      onError: (err) => setNotice({ type: 'error', message: getErrorMessage(err, 'Could not verify the pending orders.') }),
    });
  return (
    <>
      <div className="auto-toolbar">
        <label>
          From <input type="date" value={range.from} onChange={(e) => setRange((r) => ({ ...r, from: e.target.value }))} />
        </label>
        <label>
          To <input type="date" value={range.to} onChange={(e) => setRange((r) => ({ ...r, to: e.target.value }))} />
        </label>
        {(range.from || range.to) && (
          <button type="button" className="filters__reset" onClick={() => setRange({ from: '', to: '' })}>
            Last 30 days
          </button>
        )}
        <Updated at={d.generatedAt} period={d.period} />
      </div>
      <Notice notice={notice} onClose={() => setNotice(null)} />

      <section className="auto-status-row" aria-label="Automation status">
        <article className="auto-status">
          <span className={`auto-dot ${d.automations.autoConfirm.enabled ? 'is-on' : ''}`} />
          <div>
            <strong>Order verification & automatic confirmation</strong>
            <p>{d.automations.autoConfirm.enabled ? 'On — orders that pass every check are confirmed automatically.' : 'Checks run on every new order; confirmation stays manual (switched off).'}</p>
          </div>
          <button type="button" className="btn btn--ghost btn--sm" onClick={() => goTo('settings')}>
            Settings
          </button>
        </article>
        <article className="auto-status">
          <span className="auto-dot is-on" />
          <div>
            <strong>Exception & risk detection</strong>
            <p>Rule-based checks on open orders. Alerts never change, cancel or reject an order.</p>
          </div>
          <button type="button" className="btn btn--ghost btn--sm" onClick={() => goTo('attention')}>
            Review
          </button>
        </article>
        <article className="auto-status">
          <span className="auto-dot is-on" />
          <div>
            <strong>Inventory insights</strong>
            <p>Read-only recommendations from stock and sales. Stock is never changed automatically.</p>
          </div>
          <button type="button" className="btn btn--ghost btn--sm" onClick={() => goTo('inventory')}>
            Open
          </button>
        </article>
      </section>

      <section className="stat-grid stat-grid--compact auto-cards" aria-busy={q.isFetching}>
        {cards.map((c) =>
          c.to ? (
            <Link key={c.label} to={c.to} search={{ status: 'Pending' }} className={`stat-card ${c.warn ? 'auto-card--warn' : ''}`}>
              <p className="stat-card__label">{c.label}</p>
              <p className="stat-card__value">{c.value.toLocaleString()}</p>
              <p className="stat-card__note">{c.note}</p>
            </Link>
          ) : (
            <button key={c.label} type="button" className={`stat-card stat-card--button ${c.warn ? 'auto-card--warn' : ''}`} onClick={() => goTo(c.tab, c.source)}>
              <p className="stat-card__label">{c.label}</p>
              <p className="stat-card__value">{c.value.toLocaleString()}</p>
              <p className="stat-card__note">{c.note}</p>
            </button>
          )
        )}
      </section>

      {d.orders.awaitingVerification > 0 && (
        <div className="panel auto-callout">
          <p>
            <strong>{d.orders.awaitingVerification}</strong> Pending order(s) have not been checked yet (placed before the automation existed, or while a check was interrupted).
          </p>
          <button type="button" className="btn btn--primary btn--sm btn--solid" onClick={runBacklog} disabled={backlog.isPending}>
            {backlog.isPending ? 'Checking…' : 'Verify pending orders'}
          </button>
        </div>
      )}

      <section className="panel">
        <h2 className="panel__title panel__title--sm">Recent automation activity</h2>
        <ActivityList entries={d.recentActivity} />
      </section>
    </>
  );
}

// ---------------------------------------------------------------- alerts
function AlertCard({ alert, onNotice }) {
  const close = useCloseExceptionMutation();
  const [note, setNote] = useState('');
  const [explain, setExplain] = useState(null);
  const [explaining, setExplaining] = useState(false);
  const act = (action) =>
    close.mutate(
      { id: alert.id, action, note: note.trim() },
      {
        onSuccess: (res) => onNotice({ type: 'success', message: `${res.message} (${alert.orderNumber}).` }),
        onError: (err) => onNotice({ type: 'error', message: getErrorMessage(err, 'Could not update the alert.') }),
      }
    );
  const askExplain = async () => {
    if (explaining) return;
    setExplaining(true);
    try {
      setExplain(await explainOrderExceptionRequest(alert.id));
    } catch (err) {
      setExplain({ explanation: getErrorMessage(err, 'No explanation available right now.'), source: 'error' });
    } finally {
      setExplaining(false);
    }
  };
  const open = alert.status === 'open';
  return (
    <article className={`auto-alert auto-alert--${alert.priority}`}>
      <header className="auto-alert__head">
        <PriorityBadge priority={alert.priority} />
        <h3>{alert.title}</h3>
        {!open && <span className="flag">{alert.status.replace('_', ' ')}</span>}
      </header>
      <dl className="auto-alert__facts">
        <div>
          <dt>Order</dt>
          <dd>
            <Link to={`/admin/orders/${alert.orderId}`}>{alert.orderNumber}</Link>
          </dd>
        </div>
        <div>
          <dt>Customer</dt>
          <dd>{alert.customerName}</dd>
        </div>
        <div>
          <dt>Order date</dt>
          <dd>{alert.orderDate ? formatDate(alert.orderDate) : '—'}</dd>
        </div>
        <div>
          <dt>Amount</dt>
          <dd>{alert.orderAmount != null ? formatPKR(alert.orderAmount) : '—'}</dd>
        </div>
        <div>
          <dt>Status</dt>
          <dd>{alert.orderStatus}</dd>
        </div>
      </dl>
      <p className="auto-alert__reason">
        <strong>Why: </strong>
        {alert.reason}
      </p>
      <p className="auto-alert__action">
        <strong>Recommended: </strong>
        {alert.recommendedAction}
      </p>
      {explain && (
        <p className="auto-alert__explain">
          {explain.explanation}
          <small>{explain.source === 'ai' ? ' — wording by Gemini, based only on the facts above' : explain.source === 'standard' ? ' — standard explanation' : ''}</small>
        </p>
      )}
      {open ? (
        <div className="auto-alert__controls">
          <input type="text" value={note} maxLength={300} onChange={(e) => setNote(e.target.value)} placeholder="Note (optional)" aria-label={`Note for ${alert.orderNumber}`} />
          <button type="button" className="btn btn--primary btn--sm btn--solid" onClick={() => act('resolve')} disabled={close.isPending}>
            Mark resolved
          </button>
          <button type="button" className="btn btn--ghost btn--sm" onClick={() => act('dismiss')} disabled={close.isPending}>
            Dismiss
          </button>
          <button type="button" className="btn btn--ghost btn--sm" onClick={askExplain} disabled={explaining}>
            {explaining ? 'Explaining…' : 'Explain'}
          </button>
        </div>
      ) : (
        <p className="auto-meta">
          {alert.status === 'auto_resolved' ? 'Closed automatically' : `${alert.status === 'resolved' ? 'Resolved' : 'Dismissed'} by ${alert.closedByName || 'an admin'}`}
          {alert.closedAt ? ` on ${formatDateTime(alert.closedAt)}` : ''}
          {alert.closingNote ? ` — ${alert.closingNote}` : ''}
        </p>
      )}
    </article>
  );
}

function OrderAlerts() {
  const [filters, setFilters] = useState({ status: 'open', priority: '', page: 1 });
  const [notice, setNotice] = useState(null);
  const params = { status: filters.status, priority: filters.priority || undefined, page: filters.page, limit: 10 };
  const q = useQuery({ queryKey: ['admin', 'automation', 'exceptions', params], queryFn: () => getOrderExceptions(params), placeholderData: keepPreviousData });
  const set = (patch) => setFilters((f) => ({ ...f, page: 1, ...patch }));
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
          <select value={filters.priority} onChange={(e) => set({ priority: e.target.value })} aria-label="Priority">
            <option value="">All priorities</option>
            <option value="high">High Priority</option>
            <option value="medium">Medium Priority</option>
            <option value="low">Low Priority</option>
          </select>
          <button type="button" className="btn btn--ghost btn--sm" onClick={() => q.refetch()} disabled={q.isFetching}>
            <Icon name="refresh" size={16} /> {q.isFetching ? 'Checking…' : 'Refresh'}
          </button>
          {q.data && <Updated at={q.data.generatedAt} />}
        </div>
        {q.isError && !q.data ? (
          <ErrorState error={q.error} onRetry={() => q.refetch()} />
        ) : !q.data ? (
          <Loading text="Checking orders…" />
        ) : q.data.alerts.length === 0 ? (
          <div className="empty-state">
            <span className="empty-state__icon">
              <Icon name="check" size={28} />
            </span>
            <h2>{filters.status === 'open' ? 'Nothing needs attention' : 'No alerts here'}</h2>
            <p>Orders are checked with fixed rules (duplicates, failed checks, cancellations, unusual amounts, waiting times).</p>
          </div>
        ) : (
          <div className={`auto-alert-list ${q.isFetching ? 'is-refreshing' : ''}`}>
            {q.data.alerts.map((a) => (
              <AlertCard key={a.id} alert={a} onNotice={setNotice} />
            ))}
            <Pagination page={q.data.pagination.page} pages={q.data.pagination.pages} total={q.data.pagination.total} limit={q.data.pagination.limit} onChange={(n) => setFilters((f) => ({ ...f, page: n }))} />
          </div>
        )}
      </div>
    </>
  );
}

const SOURCES = [
  { key: 'orders', label: 'Orders' },
  { key: 'system', label: 'System' },
];
function Attention({ source, onSource }) {
  return (
    <>
      <div className="auto-source" role="group" aria-label="Kind of alert">
        {SOURCES.map((s) => (
          <button key={s.key} type="button" className={`btn btn--sm ${s.key === source ? 'btn--primary btn--solid' : 'btn--ghost'}`} aria-pressed={s.key === source} onClick={() => onSource(s.key)}>
            {s.label}
          </button>
        ))}
      </div>
      {source === 'system' ? <SystemAlerts /> : <OrderAlerts />}
    </>
  );
}

// ---------------------------------------------------------------- inventory
const INV_VIEWS = [
  { key: 'attention', label: 'Needs attention' },
  { key: 'restock', label: 'Restock recommended' },
  { key: 'low', label: 'Low stock' },
  { key: 'out', label: 'Out of stock' },
  { key: 'fast', label: 'Fast-selling' },
  { key: 'slow', label: 'Slow-moving' },
  { key: 'all', label: 'All products' },
];
function Inventory() {
  const [view, setView] = useState('attention');
  const [periodDays, setPeriodDays] = useState('');
  const params = { view, periodDays: periodDays || undefined };
  const q = useQuery({ queryKey: ['admin', 'automation', 'inventory', params], queryFn: () => getInventoryInsights(params), placeholderData: keepPreviousData });
  const d = q.data;
  return (
    <div className="panel panel--flush">
      <div className="filters">
        <select value={view} onChange={(e) => setView(e.target.value)} aria-label="Inventory view">
          {INV_VIEWS.map((v) => (
            <option key={v.key} value={v.key}>
              {v.label}
            </option>
          ))}
        </select>
        <select value={periodDays} onChange={(e) => setPeriodDays(e.target.value)} aria-label="Sales period">
          <option value="">Default period{d ? ` (${d.settings.periodDays} days)` : ''}</option>
          {[7, 14, 30, 60, 90].map((n) => (
            <option key={n} value={n}>
              Last {n} days
            </option>
          ))}
        </select>
        {d && <Updated at={d.generatedAt} period={d.period} />}
      </div>
      {d && (
        <p className="auto-note">
          Sales = units in orders of the period, cancelled orders excluded; Pending orders count as reserved because checkout already took their stock. Stock is one number per product (shared by its sizes and colours). Restock aims for {d.settings.targetCoverageDays} days of sales.
          {!d.enoughHistoryForSlowMoving && ' Slow-moving products are only shown once the store has at least 20 orders in the period.'}
        </p>
      )}
      {q.isError && !d ? (
        <ErrorState error={q.error} onRetry={() => q.refetch()} />
      ) : !d ? (
        <Loading text="Calculating inventory insights…" />
      ) : d.items.length === 0 ? (
        <div className="empty-state">
          <span className="empty-state__icon">
            <Icon name="inventory" size={28} />
          </span>
          <h2>Nothing in this view</h2>
          <p>No product matches “{INV_VIEWS.find((v) => v.key === view)?.label}” for this period.</p>
        </div>
      ) : (
        <div className={`table-wrap ${q.isFetching ? 'is-refreshing' : ''}`}>
          <table className="data-table auto-inv-table">
            <thead>
              <tr>
                <th>Product</th>
                <th>Priority</th>
                <th>Stock</th>
                <th>Sold / day</th>
                <th>Stock lasts</th>
                <th>Restock</th>
                <th>Reason</th>
              </tr>
            </thead>
            <tbody>
              {d.items.map((i) => (
                <tr key={i.productId} className={i.isActive ? '' : 'is-inactive'}>
                  <td data-label="Product">
                    <div className="product-cell">
                      <ProductThumb product={{ images: i.image ? [i.image] : [], name: i.name }} size="sm" />
                      <div>
                        <Link to={`/admin/products/${i.productId}`} className="product-cell__name">
                          {i.name}
                        </Link>
                        <div className="product-cell__meta">
                          {i.flags.fastSelling && <span className="flag">Fast-selling</span>}
                          {i.flags.slowMoving && <span className="flag">Slow-moving</span>}
                          {i.confidence === 'limited' && <span className="flag">Limited data</span>}
                          {!i.isActive && <span className="flag">Inactive</span>}
                        </div>
                      </div>
                    </div>
                  </td>
                  <td data-label="Priority">
                    <PriorityBadge priority={i.priority} />
                  </td>
                  <td data-label="Stock" className="nowrap">
                    {i.stock ?? '—'}
                  </td>
                  <td data-label="Sold / day" className="nowrap" title={`${i.unitsSold} units in ${i.daysObserved} days (${i.pendingUnits} reserved in Pending orders)`}>
                    {i.dailyVelocity} <span className="muted">({i.unitsSold} in {i.daysObserved} d)</span>
                  </td>
                  <td data-label="Stock lasts" className="nowrap">
                    {i.coverageDays === null ? <span className="muted">no sales</span> : `${i.coverageDays} days`}
                  </td>
                  <td data-label="Restock" className="nowrap">
                    {i.recommendedRestock > 0 ? (
                      <strong>
                        +{i.recommendedRestock}
                        {i.recommendationBasis === 'minimum_level' && <span className="muted"> (min. level)</span>}
                      </strong>
                    ) : (
                      <span className="muted">—</span>
                    )}
                  </td>
                  <td data-label="Reason" className="auto-inv-reason">
                    {i.reason || <span className="muted">—</span>}
                    {i.variants.length > 0 && <small> Sold by variant: {i.variants.map((v) => `${[v.size, v.color].filter(Boolean).join('/') || 'one size'} ${v.units}`).join(', ')}</small>}
                    <Link to="/admin/inventory" search={{ search: i.name }} className="auto-inv-link">
                      Update stock
                    </Link>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------- activity
const ACTION_TEXT = {
  'order.auto_confirmed': 'Order confirmed automatically',
  'order.verification_failed': 'Order needs review',
  'order.verification_passed': 'Order verified',
  'order.status_changed': 'Order status changed',
  'alert.created': 'Alert raised',
  'alert.resolved': 'Alert resolved',
  'alert.dismissed': 'Alert dismissed',
  'alert.auto_resolved': 'Alert closed automatically',
  'settings.updated': 'Settings changed',
  'order.shipping_updated': 'Shipping details changed',
  'order.restock_retried': 'Stock return retried',
  'inventory.stock_changed': 'Stock changed',
  'product.created': 'Product added',
  'product.updated': 'Product edited',
  'product.price_changed': 'Price changed',
  'product.status_changed': 'Product visibility changed',
  'product.deleted': 'Product deleted',
  'category.created': 'Category added',
  'category.updated': 'Category edited',
  'category.status_changed': 'Category visibility changed',
  'category.deleted': 'Category deleted',
  'review.status_changed': 'Review moderated',
  'review.deleted': 'Review deleted',
  'report.generated': 'Business report made',
  'report.regenerated': 'Business report made again',
  'report.emailed': 'Business report e-mailed',
};
function ActivityList({ entries }) {
  if (!entries?.length) return <p className="muted">No activity yet.</p>;
  return (
    <ul className="auto-activity">
      {entries.map((e) => (
        <li key={e.id}>
          <span className={`auto-actor auto-actor--${e.actorType}`}>{e.actorType === 'system' ? 'Automatic' : 'Manual'}</span>
          <div>
            <strong>{ACTION_TEXT[e.action] || e.action}</strong>
            {e.targetLabel && e.targetType === 'order' ? (
              <>
                {' · '}
                <Link to={`/admin/orders/${e.targetId}`}>{e.targetLabel}</Link>
              </>
            ) : e.targetLabel ? (
              ` · ${e.targetLabel}`
            ) : null}
            <p>{e.summary}</p>
            <small>
              {formatDateTime(e.createdAt)} · {e.actorName}
            </small>
          </div>
        </li>
      ))}
    </ul>
  );
}
function Activity() {
  const [f, setF] = useState({ actorType: '', page: 1 });
  const params = { actorType: f.actorType || undefined, page: f.page, limit: 25 };
  const q = useQuery({ queryKey: ['admin', 'automation', 'audit', params], queryFn: () => getAutomationAudit(params), placeholderData: keepPreviousData });
  return (
    <div className="panel">
      <div className="filters filters--plain">
        <select value={f.actorType} onChange={(e) => setF({ actorType: e.target.value, page: 1 })} aria-label="Who">
          <option value="">Automatic and manual</option>
          <option value="system">Automatic only</option>
          <option value="admin">Manual (admins) only</option>
        </select>
      </div>
      {q.isError && !q.data ? (
        <ErrorState error={q.error} onRetry={() => q.refetch()} />
      ) : !q.data ? (
        <Loading text="Loading activity…" />
      ) : (
        <>
          <ActivityList entries={q.data.entries} />
          <Pagination page={q.data.pagination.page} pages={q.data.pagination.pages} total={q.data.pagination.total} limit={q.data.pagination.limit} onChange={(n) => setF((x) => ({ ...x, page: n }))} />
        </>
      )}
    </div>
  );
}

// ---------------------------------------------------------------- settings
const NUMBER_FIELDS = [
  ['risk', 'duplicateWindowMinutes', 'Duplicate / similar order window', 'minutes', 5, 1440],
  ['risk', 'pendingAlertHours', 'Flag Pending orders after', 'hours', 1, 720],
  ['risk', 'cancellationThreshold', 'Flag after this many cancellations in 30 days', 'orders', 2, 50],
  ['risk', 'largeOrderAmount', 'Large first order from', 'PKR', 1000, 10000000],
  ['inventory', 'periodDays', 'Sales history used', 'days', 7, 180],
  ['inventory', 'targetCoverageDays', 'Restock for', 'days of sales', 7, 180],
  ['inventory', 'lowCoverageDays', 'High priority when stock lasts at most', 'days', 1, 60],
  ['inventory', 'fastSellingPerDay', 'Fast-selling from', 'units per day', 0.05, 100],
];
function SettingsForm({ settings, setNotice }) {
  const save = useAutomationSettingsMutation();
  const [draft, setDraft] = useState(() => ({ risk: { ...settings.risk }, inventory: { ...settings.inventory } }));
  const submit = (body) =>
    save.mutate(
      { ...body, expectedVersion: settings.meta.version },
      {
        onSuccess: (res) => setNotice({ type: 'success', message: res.message }),
        onError: (err) => setNotice({ type: 'error', message: getErrorMessage(err, 'Could not save the settings.') }),
      }
    );
  const changed = {};
  for (const [g, k] of NUMBER_FIELDS) if (Number(draft[g][k]) !== settings[g][k]) (changed[g] ||= {})[k] = Number(draft[g][k]);
  return (
    <>
      <section className="panel">
        <h2 className="panel__title panel__title--sm">Automatic order confirmation</h2>
        <p className="panel__lead">
          Every new order is checked (customer, products, sizes/colours, quantities, reserved stock, prices, totals, delivery details, duplicates). When this is on, an order that passes every check and has no high-priority alert moves from Pending to Confirmed by itself, and the customer gets the usual confirmation e-mail. When it is off, nothing is confirmed automatically.
        </p>
        <Toggle
          id="auto-confirm"
          label={settings.autoConfirm.enabled ? 'On — eligible orders are confirmed automatically' : 'Off — admins confirm every order'}
          description={save.isPending ? 'Saving…' : 'Only admins can change this. Every change is recorded in the activity log.'}
          checked={settings.autoConfirm.enabled}
          onChange={(v) => !save.isPending && submit({ autoConfirm: { enabled: v } })}
        />
        <p className="auto-meta">{settings.meta.saved ? `Last changed ${formatDateTime(settings.meta.updatedAt)} by ${settings.meta.updatedByName}` : 'Using the default settings (never changed).'}</p>
      </section>
      <section className="panel">
        <h2 className="panel__title panel__title--sm">Alert and inventory thresholds</h2>
        <form
          className="auto-settings-grid"
          onSubmit={(e) => {
            e.preventDefault();
            if (Object.keys(changed).length && !save.isPending) submit(changed);
          }}
        >
          {NUMBER_FIELDS.map(([g, k, label, unit, min, max]) => (
            <label key={`${g}.${k}`} className="field">
              <span>{label}</span>
              <span className="auto-input-unit">
                <input type="number" min={min} max={max} step={k === 'fastSellingPerDay' ? 0.05 : 1} value={draft[g][k]} onChange={(e) => setDraft((d) => ({ ...d, [g]: { ...d[g], [k]: e.target.value } }))} />
                <small>{unit}</small>
              </span>
            </label>
          ))}
          <div className="auto-settings-actions">
            <button type="submit" className="btn btn--primary btn--sm btn--solid" disabled={!Object.keys(changed).length || save.isPending}>
              {save.isPending ? 'Saving…' : 'Save thresholds'}
            </button>
          </div>
        </form>
      </section>
    </>
  );
}
function Settings() {
  const q = useQuery({ queryKey: ['admin', 'automation', 'settings'], queryFn: getAutomationSettings });
  // (the notice lives here: the form is re-created with the saved values after every save)
  const [notice, setNotice] = useState(null);
  if (q.isError && !q.data) return <ErrorState error={q.error} onRetry={() => q.refetch()} />;
  if (!q.data) return <Loading text="Loading settings…" />;
  return (
    <>
      <Notice notice={notice} onClose={() => setNotice(null)} />
      <SettingsForm key={q.data.meta.version} settings={q.data} setNotice={setNotice} />
    </>
  );
}

// ---------------------------------------------------------------- page
function AdminAutomation() {
  const { get, setFilters } = useUrlFilters(DEFAULTS);
  const tab = TABS.some((t) => t.key === get('tab')) ? get('tab') : 'overview';
  const source = get('source') === 'system' ? 'system' : 'orders';
  const goTo = (key, from = '') => setFilters({ tab: key, source: from, report: '' });
  return (
    <div className="automation-page">
      <div className="admin-page-head">
        <div>
          <p className="admin-page-head__eyebrow">Smart automation</p>
          <h1 className="admin-page-head__title">Automation</h1>
          <p className="admin-page-head__lead">Order checks, alerts that need your attention, and restocking advice — all from your live store data.</p>
        </div>
      </div>
      <nav className="auto-tabs" aria-label="Automation sections">
        {TABS.map((t) => (
          <button key={t.key} type="button" className={t.key === tab ? 'is-active' : ''} aria-current={t.key === tab ? 'page' : undefined} onClick={() => goTo(t.key)}>
            {t.label}
          </button>
        ))}
      </nav>
      {tab === 'overview' && <Overview goTo={goTo} />}
      {tab === 'attention' && <Attention source={source} onSource={(s) => setFilters({ source: s })} />}
      {tab === 'inventory' && <Inventory />}
      {tab === 'reports' && <BusinessReports open={get('report')} onOpen={(report) => setFilters({ report })} />}
      {tab === 'activity' && <Activity />}
      {tab === 'settings' && <Settings />}
    </div>
  );
}

export default AdminAutomation;
