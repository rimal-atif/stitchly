import { useState } from 'react';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import ConfirmDialog from './ConfirmDialog.jsx';
import Icon from './Icon.jsx';
import Notice from './Notice.jsx';
import Pagination from './Pagination.jsx';
import { useReportMutation } from '../../hooks/useAdminMutations.js';
import { getBusinessReport, getBusinessReports, getErrorMessage } from '../../services/api.js';
import { formatDateTime, formatPKR } from '../../utils/format.js';

/*
 * Admin → Automation → Business reports. Every figure is calculated and stored by the server (server/docs/BUSINESS-REPORTS.md);
 * this page only shows it. The open report is part of the address, so the link in the e-mail leads straight to it.
 */
const TYPES = { daily: 'Daily', weekly: 'Weekly' };
const count = (n) => Number(n || 0).toLocaleString('en-PK');
const rate = (n) => (n === null ? 'N/A' : `${n}%`);

const deliveryText = (d) => {
  switch (d.status) {
    case 'sent':
      return 'Accepted by Brevo';
    case 'sending':
      return 'Being sent';
    case 'waiting':
      return d.error ? 'Not sent yet' : 'Waiting to be sent';
    case 'failed':
      return d.sentAt ? 'Last e-mail failed' : 'Not sent';
    default:
      return 'Not e-mailed';
  }
};
const statusText = (r) => (r.generation.running ? 'Being made' : r.generation.status === 'ready' ? 'Ready' : r.generation.status === 'failed' ? 'Failed' : 'Interrupted');

const Failed = ({ error, onRetry, text }) => (
  <div className="empty-state">
    <p className="form-alert">{getErrorMessage(error, text)}</p>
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

/** columns: [label, value(row), isText?] — the first one is the row's name, the others are numbers unless isText */
function Table({ title, note, columns, rows, empty = 'Nothing in this period.' }) {
  return (
    <section className="panel panel--flush report-section">
      <h3 className="report-section__title">{title}</h3>
      {note && <p className="auto-note">{note}</p>}
      {rows.length === 0 ? (
        <p className="report-section__empty">{empty}</p>
      ) : (
        <div className="table-wrap">
          <table className="data-table report-table">
            <thead>
              <tr>
                {columns.map(([label, , isText], n) => (
                  <th key={label} scope="col" className={n && !isText ? 'report-table__number' : undefined}>
                    {label}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((row, i) => (
                <tr key={i}>
                  {columns.map(([label, value, isText], n) => (
                    <td key={label} data-label={label} className={n && !isText ? 'report-table__number' : undefined}>
                      {value(row)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

const Card = ({ label, value, note }) => (
  <article className="stat-card">
    <p className="stat-card__label">{label}</p>
    <p className="stat-card__value">{value}</p>
    {note && <p className="stat-card__note">{note}</p>}
  </article>
);

// ---------------------------------------------------------------- comparison
const SHOW = { count, money: formatPKR, rate };
const signed = (n, show) => (n > 0 ? `+${show(n)}` : n < 0 ? `−${show(-n)}` : show(0));
const shown = (m, value) => (value === null ? 'N/A' : SHOW[m.kind](value));
const COMPARISON = [
  ['Figure', (m) => m.label],
  ['Week before', (m) => shown(m, m.previous)],
  ['This week', (m) => shown(m, m.current)],
  ['Difference', (m) => (m.difference === null ? 'N/A' : signed(m.difference, m.kind === 'rate' ? (n) => `${n} points` : SHOW[m.kind]))],
  ['Change', (m) => (m.percent === null ? 'N/A' : signed(m.percent, (n) => `${n}%`))],
];
const PRODUCTS = [
  ['Product', (p) => (p.inCatalogue ? p.name : `${p.name} (no longer in the catalogue)`)],
  ['Units', (p) => count(p.units)],
  ['Orders', (p) => count(p.orders)],
  ['Order value', (p) => formatPKR(p.value)],
];
const STOCK = [
  ['Product', (p) => p.name],
  ['Category', (p) => p.category || '—', true],
  ['Stock', (p) => count(p.stock)],
];
const more = (list) => (list.total > list.items.length ? `The first ${list.items.length} of ${count(list.total)} are shown. The Inventory page lists all.` : '');

function Figures({ report }) {
  const { data: d } = report;
  const { overview: o, cancellations: c, inventory: i, customers, operations: ops } = d;
  const m = ops.monitoring;
  return (
    <>
      <section className="stat-grid auto-cards report-cards" aria-label="Key figures">
        <Card label="Orders placed" value={count(o.ordersPlaced)} note={`worth ${formatPKR(o.grossOrderValue)} (gross)`} />
        <Card label="Net order value" value={formatPKR(o.netOrderValue)} note="ordered, without cancelled orders; not money received" />
        <Card label="Completed sales" value={formatPKR(o.completedSales.value)} note={`${count(o.completedSales.count)} delivered in this period`} />
        <Card label="Revenue" value={formatPKR(o.revenue.value)} note={`${count(o.revenue.count)} delivered and paid`} />
        <Card label="Average order value" value={o.averageOrderValue === null ? 'N/A' : formatPKR(o.averageOrderValue)} note="net value per order not cancelled" />
        <Card label="Cancelled" value={count(c.ofOrdersPlaced)} note={`${rate(c.rate)} of the orders placed, ${formatPKR(c.value)}`} />
        <Card label="New customers" value={count(customers.newRegistrations)} note={`${count(customers.totalRegistered)} accounts in total`} />
        <Card label="Stock to check" value={count(i.lowStock + i.outOfStock)} note={`${count(i.lowStock)} low · ${count(i.outOfStock)} out of stock`} />
      </section>

      {report.warnings.length > 0 && (
        <section className="panel">
          <h3 className="panel__title panel__title--sm">Warnings</h3>
          <ul className="report-list">
            {report.warnings.map((w) => (
              <li key={w}>{w}</li>
            ))}
          </ul>
        </section>
      )}

      {d.comparison && <Table title={`Compared with ${d.comparison.label}`} note="N/A: a percentage cannot be calculated when the earlier figure is zero. More or less is not good or bad by itself." columns={COMPARISON} rows={d.comparison.metrics} />}
      {d.days && (
        <Table
          title="Day by day"
          note="Orders and net value count on the day of the order, completed sales on the day of delivery."
          columns={[
            ['Day', (x) => x.label],
            ['Orders', (x) => count(x.ordersPlaced)],
            ['Cancelled', (x) => count(x.cancelled)],
            ['Net value', (x) => formatPKR(x.netOrderValue)],
            ['Completed sales', (x) => (x.completedOrders ? `${formatPKR(x.completedSales)} (${count(x.completedOrders)})` : formatPKR(0))],
          ]}
          rows={d.days}
        />
      )}

      <div className="report-columns">
        <Table
          title="Orders by status"
          note="The orders placed in this period, with the status they had when the report was made."
          columns={[
            ['Status', (x) => x.status],
            ['Orders', (x) => count(x.count)],
            ['Value', (x) => formatPKR(x.value)],
          ]}
          rows={d.byStatus}
        />
        <div>
          {[
            ['Payment status', d.byPaymentStatus],
            ['Payment method', d.byPaymentMethod],
          ].map(([title, rows]) => (
            <Table
              key={title}
              title={title}
              columns={[
                [title, (x) => x.name],
                ['Orders', (x) => count(x.count)],
                ['Value', (x) => formatPKR(x.value)],
              ]}
              rows={rows}
              empty="No orders in this period."
            />
          ))}
        </div>
      </div>

      <Table title="Best sellers by units" note="Orders that are not cancelled, with the names and prices of the order. Values leave out delivery charges." columns={PRODUCTS} rows={d.products.byUnits} empty="Nothing was sold in this period." />
      <Table title="Best sellers by order value" columns={PRODUCTS} rows={d.products.byValue} empty="Nothing was sold in this period." />
      <Table
        title="Categories"
        columns={[
          ['Category', (x) => x.name],
          ['Units', (x) => count(x.units)],
          ['Orders', (x) => count(x.orders)],
          ['Order value', (x) => formatPKR(x.value)],
          ['Share', (x) => rate(x.share)],
        ]}
        rows={d.categories}
        empty="Nothing was sold in this period."
      />

      <section className="panel">
        <h3 className="panel__title panel__title--sm">Stock when the report was made</h3>
        <p className="report-text">
          {count(i.activeProducts)} active products: {count(i.available)} in stock, {count(i.lowStock)} low ({i.threshold} or fewer left), {count(i.outOfStock)} out of stock. Hidden products ({count(i.hiddenProducts)}) are not counted.
        </p>
      </section>
      {i.warnings.total > 0 && (
        <Table
          title="Restock soon"
          note={more(i.warnings)}
          columns={[
            ['Product', (p) => p.name],
            ['Why', (p) => p.reason, true],
            ['Stock', (p) => count(p.stock)],
          ]}
          rows={i.warnings.items}
        />
      )}
      <div className="report-columns">
        <Table title="Low stock" note={more(i.lowStockItems)} columns={STOCK} rows={i.lowStockItems.items} empty="No active product is low on stock." />
        <Table title="Out of stock" note={more(i.outOfStockItems)} columns={STOCK} rows={i.outOfStockItems.items} empty="No active product is out of stock." />
      </div>

      <div className="report-columns">
        <Table
          title="Customers"
          columns={[
            ['', (x) => x[0]],
            ['Number', (x) => count(x[1])],
          ]}
          rows={[
            ['New accounts in this period', customers.newRegistrations],
            ['Customers who ordered', customers.ordering],
            ['of these, first order', customers.firstTime],
            ['of these, returning', customers.returning],
            ['Registered customers now', customers.totalRegistered],
          ]}
        />
        <Table
          title="Operations"
          columns={[
            ['', (x) => x[0]],
            ['Number', (x) => x[1]],
          ]}
          rows={[
            ['Orders cancelled in this period, whenever placed', count(c.cancelledInPeriod.count)],
            ['Delivered but not marked as paid', count(o.deliveredNotPaid.count)],
            ['Orders waiting for confirmation now', count(ops.waitingOrders)],
            ['Customer notifications that failed', count(ops.failedNotifications)],
            ['Customer e-mails reported as failed', count(ops.failedEmails)],
            ['Automation problems in this period', m ? count(m.automation) : 'Not available'],
            ['Critical and high system alerts open now', m ? count(m.openSerious) : 'Not available'],
            ['Order alerts open now', count(ops.openOrderAlerts)],
          ]}
        />
      </div>
    </>
  );
}

// ---------------------------------------------------------------- one report
function ReportDetail({ type, period, enabled, onBack, onNotice }) {
  const [version, setVersion] = useState(undefined);
  const [asking, setAsking] = useState(''); // '' | regenerate | send
  const change = useReportMutation();
  const q = useQuery({
    queryKey: ['admin', 'automation', 'reports', type, period, version],
    queryFn: () => getBusinessReport(type, period, version),
    placeholderData: keepPreviousData,
    refetchInterval: (query) => (query.state.data?.generation.running || query.state.data?.delivery.status === 'sending' ? 5000 : false),
  });
  const back = (
    <button type="button" className="btn btn--ghost btn--sm" onClick={onBack}>
      All reports
    </button>
  );
  if (q.isError && !q.data)
    return (
      <div className="panel">
        <Failed error={q.error} onRetry={() => q.refetch()} text="Could not load the report." />
        <div className="report-center">{back}</div>
      </div>
    );
  if (!q.data) return <Loading text="Loading report…" />;

  const r = q.data;
  const d = r.delivery;
  const current = r.shownRevision === r.revision;
  const ready = r.generation.status === 'ready';
  const sendable = enabled && ready && current && d.status !== 'sending' && !(d.status === 'sent' && d.revision === r.revision);
  const run = () =>
    change.mutate(
      { action: asking, type, period, body: asking === 'regenerate' ? { replaceSent: Boolean(d.sentAt) } : undefined },
      {
        onSuccess: (res) => {
          setVersion(undefined);
          onNotice({ type: 'success', message: `${res.message}.`.replace('..', '.') });
        },
        onError: (err) => onNotice({ type: 'error', message: getErrorMessage(err, 'That did not work. Please try again.') }),
        onSettled: () => setAsking(''),
      }
    );
  return (
    <div className={q.isPlaceholderData ? 'is-refreshing' : undefined}>
      <section className="panel">
        <div className="report-head">
          <div>
            <p className="auto-meta">{TYPES[r.type]} business report</p>
            <h2 className="report-head__title">{r.label}</h2>
          </div>
          <div className="report-head__actions">
            {back}
            {enabled && (
              <button type="button" className="btn btn--ghost btn--sm" onClick={() => setAsking('regenerate')} disabled={change.isPending || r.generation.running}>
                Make again
              </button>
            )}
            {sendable && (
              <button type="button" className="btn btn--primary btn--sm btn--solid" onClick={() => setAsking('send')} disabled={change.isPending}>
                Send e-mail
              </button>
            )}
          </div>
        </div>
        <dl className="auto-alert__facts">
          <div>
            <dt>Made</dt>
            <dd>{r.generatedAt ? formatDateTime(r.generatedAt) : statusText(r)}</dd>
          </div>
          <div>
            <dt>Made by</dt>
            <dd>{r.generatedBy || 'Schedule'}</dd>
          </div>
          <div>
            <dt>E-mail to admin</dt>
            <dd>
              {deliveryText(d)}
              {d.sentAt ? ` · ${formatDateTime(d.sentAt)}` : ''}
              {d.sentAt && r.versions.length > 1 ? ` (version ${d.revision})` : ''}
            </dd>
          </div>
          {r.versions.length > 1 && (
            <div>
              <dt>
                <label htmlFor="report-version">Version</label>
              </dt>
              <dd>
                <select id="report-version" value={r.shownRevision} onChange={(e) => setVersion(Number(e.target.value))}>
                  {r.versions.map((v) => (
                    <option key={v.revision} value={v.revision}>
                      {v.revision}
                      {v.revision === r.revision ? ' (newest)' : ''}
                    </option>
                  ))}
                </select>
              </dd>
            </div>
          )}
        </dl>
        {d.error && <p className="auto-meta">{d.error}{d.nextAt ? `. Next try: ${formatDateTime(d.nextAt)}` : ''}</p>}
        {r.summary.length > 0 && (
          <div className="report-text">
            {r.summary.map((s) => (
              <p key={s}>{s}</p>
            ))}
          </div>
        )}
      </section>

      {r.data ? (
        <>
          <Figures report={r} />
          <section className="panel">
            <h3 className="panel__title panel__title--sm">How to read these figures</h3>
            <ul className="report-list">
              {r.notes.map((n) => (
                <li key={n}>{n}</li>
              ))}
            </ul>
          </section>
        </>
      ) : (
        <div className="empty-state">
          <h2>{r.generation.running ? 'This report is being made' : 'This report could not be made'}</h2>
          <p>{r.generation.running ? 'It appears here in a moment.' : `${r.generation.error || 'The calculation was interrupted'}. The schedule tries again, or use “Make again”.`}</p>
        </div>
      )}

      <ConfirmDialog
        open={asking === 'regenerate'}
        title="Make this report again?"
        message={`The order figures are calculated again for the same period. Stock and alerts are taken as they are now. The present version is kept${d.sentAt ? '; the version that was e-mailed stays as it is, and the new one is not e-mailed by itself' : ''}.`}
        confirmLabel="Make again"
        loading={change.isPending}
        onConfirm={run}
        onCancel={() => setAsking('')}
      />
      <ConfirmDialog
        open={asking === 'send'}
        title="Send this report by e-mail?"
        message={`It goes to the shop's alert address only.${d.status === 'failed' ? ' Please check the inbox first if the result of the last try is unknown.' : ''}`}
        confirmLabel="Send e-mail"
        loading={change.isPending}
        onConfirm={run}
        onCancel={() => setAsking('')}
      />
    </div>
  );
}

// ---------------------------------------------------------------- history
function MakeReport({ schedule, onOpen, onNotice }) {
  const create = useReportMutation();
  const [type, setType] = useState('daily');
  const [date, setDate] = useState(schedule.newest.daily);
  const lastDay = type === 'daily' ? schedule.newest.daily : new Date(Date.parse(`${schedule.newest.weekly}T00:00:00Z`) + 6 * 86400e3).toISOString().slice(0, 10);
  const submit = (e) => {
    e.preventDefault();
    create.mutate(
      { action: 'create', body: { type, date } },
      {
        onSuccess: (res) => {
          onNotice({ type: 'success', message: `${res.message}.` });
          onOpen(res.report);
        },
        onError: (err) => onNotice({ type: 'error', message: getErrorMessage(err, 'Could not make the report.') }),
      }
    );
  };
  return (
    <form className="auto-toolbar" onSubmit={submit}>
      <label>
        Report{' '}
        <select
          value={type}
          onChange={(e) => {
            setType(e.target.value);
            setDate(e.target.value === 'daily' ? schedule.newest.daily : schedule.newest.weekly);
          }}
        >
          <option value="daily">Daily</option>
          <option value="weekly">Weekly</option>
        </select>
      </label>
      <label>
        {type === 'daily' ? 'Day' : 'Any day of the week'} <input type="date" value={date} max={lastDay} onChange={(e) => setDate(e.target.value)} required />
      </label>
      <button type="submit" className="btn btn--primary btn--sm btn--solid" disabled={create.isPending || !date}>
        {create.isPending ? 'Calculating…' : 'Make report'}
      </button>
      <p className="auto-meta">Finished days and weeks only. A report made here is not e-mailed by itself.</p>
    </form>
  );
}

const scheduleLine = (s) => {
  if (!s.enabled) return 'Business reports are switched off: nothing is made or e-mailed. Stored reports can still be read.';
  const next = (n) => `${formatDateTime(n.at)} (for ${n.label})`;
  return `Next daily report: ${next(s.next.daily)} · next weekly report: ${next(s.next.weekly)}${s.emailConfigured ? '' : ' · no e-mail address is configured'}`;
};

function History({ type, onType, page, onPage, onOpen, onNotice }) {
  const params = { type: type || undefined, page, limit: 10 };
  const q = useQuery({ queryKey: ['admin', 'automation', 'reports', 'list', params], queryFn: () => getBusinessReports(params), placeholderData: keepPreviousData, refetchInterval: 60000 });
  if (q.isError && !q.data) return <Failed error={q.error} onRetry={() => q.refetch()} text="Could not load the reports." />;
  if (!q.data) return <Loading text="Loading reports…" />;
  const { reports, pagination, schedule } = q.data;
  return (
    <>
      {schedule.enabled && <MakeReport schedule={schedule} onOpen={onOpen} onNotice={onNotice} />}
      <div className="panel panel--flush">
        <div className="filters">
          <select value={type} onChange={(e) => onType(e.target.value)} aria-label="Report type">
            <option value="">Daily and weekly</option>
            <option value="daily">Daily reports</option>
            <option value="weekly">Weekly reports</option>
          </select>
          <button type="button" className="btn btn--ghost btn--sm" onClick={() => q.refetch()} disabled={q.isFetching}>
            <Icon name="refresh" size={16} /> {q.isFetching ? 'Loading…' : 'Refresh'}
          </button>
          <p className="auto-meta">{scheduleLine(schedule)}</p>
        </div>
        {reports.length === 0 ? (
          <div className="empty-state">
            <h2>No reports yet</h2>
            <p>{schedule.enabled ? 'The first one appears at the time shown above, or make one now.' : 'Reports appear here once they are switched on.'}</p>
          </div>
        ) : (
          <div className={`table-wrap ${q.isPlaceholderData ? 'is-refreshing' : ''}`}>
            <table className="data-table report-table">
              <thead>
                <tr>
                  <th scope="col">Period</th>
                  <th scope="col" className="report-table__number">Orders</th>
                  <th scope="col" className="report-table__number">Net value</th>
                  <th scope="col" className="report-table__number">Completed sales</th>
                  <th scope="col">Made</th>
                  <th scope="col">E-mail</th>
                </tr>
              </thead>
              <tbody>
                {reports.map((r) => (
                  <tr key={`${r.type}-${r.period}`}>
                    <td data-label="Period">
                      <button type="button" className="report-open" onClick={() => onOpen(r)}>
                        {r.label}
                      </button>{' '}
                      <span className="flag">{TYPES[r.type]}</span>
                    </td>
                    <td data-label="Orders" className="report-table__number">{r.figures ? count(r.figures.ordersPlaced) : '—'}</td>
                    <td data-label="Net value" className="report-table__number">{r.figures ? formatPKR(r.figures.netOrderValue) : '—'}</td>
                    <td data-label="Completed sales" className="report-table__number">{r.figures ? formatPKR(r.figures.completedSales) : '—'}</td>
                    <td data-label="Made">{r.generatedAt ? formatDateTime(r.generatedAt) : statusText(r)}</td>
                    <td data-label="E-mail">{deliveryText(r.delivery)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
      <Pagination page={pagination.page} pages={pagination.pages} total={pagination.total} limit={pagination.limit} onChange={onPage} />
    </>
  );
}

/** @param open "daily-2026-12-17" or '' ; onOpen(value) changes it in the address */
function BusinessReports({ open, onOpen }) {
  const [type, setType] = useState('');
  const [page, setPage] = useState(1);
  const [notice, setNotice] = useState(null);
  const match = /^(daily|weekly)-(\d{4}-\d{2}-\d{2})$/.exec(open);
  const status = useQuery({ queryKey: ['admin', 'automation', 'reports', 'list', { limit: 1 }], queryFn: () => getBusinessReports({ limit: 1 }), enabled: Boolean(match) });
  return (
    <>
      <Notice notice={notice} onClose={() => setNotice(null)} />
      {match ? (
        <ReportDetail key={open} type={match[1]} period={match[2]} enabled={Boolean(status.data?.schedule.enabled)} onBack={() => onOpen('')} onNotice={setNotice} />
      ) : (
        <History
          type={type}
          onType={(t) => {
            setType(t);
            setPage(1);
          }}
          page={page}
          onPage={setPage}
          onOpen={(r) => onOpen(`${r.type}-${r.period}`)}
          onNotice={setNotice}
        />
      )}
    </>
  );
}

export default BusinessReports;
