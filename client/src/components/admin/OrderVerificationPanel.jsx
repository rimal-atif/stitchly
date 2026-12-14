import { useState } from 'react';
import { Link } from '@tanstack/react-router';
import { useQuery } from '@tanstack/react-query';
import Icon from './Icon.jsx';
import Notice from './Notice.jsx';
import { useRerunVerificationMutation } from '../../hooks/useAdminMutations.js';
import { getErrorMessage, getOrderVerification } from '../../services/api.js';
import { formatDateTime } from '../../utils/format.js';

/*
 * Milestone 5 — automatic verification result and alerts for one order (admin order page).
 * Shows every check, what failed and the recommended action; Pending orders can be checked again.
 */
const STATUS_TEXT = {
  confirmed: 'Verified and confirmed automatically',
  passed: 'All checks passed',
  failed: 'Needs review — not confirmed automatically',
  running: 'Being checked…',
};
const BLOCKED_TEXT = (b) =>
  b === 'auto_confirm_disabled' ? 'Automatic confirmation is switched off, so this order waits for an admin.' : b?.startsWith('alert:') ? 'Held for review because of a high-priority alert below.' : '';

function OrderVerificationPanel({ orderId, orderStatus }) {
  const q = useQuery({ queryKey: ['admin', 'automation', 'order-verification', orderId, orderStatus], queryFn: () => getOrderVerification(orderId) });
  const rerun = useRerunVerificationMutation();
  const [notice, setNotice] = useState(null);
  const d = q.data;
  const v = d?.verification;
  const openAlerts = (d?.alerts || []).filter((a) => a.status === 'open');
  const run = () =>
    rerun.mutate(orderId, {
      onSuccess: (res) => {
        setNotice({ type: res.outcome === 'failed' ? 'error' : 'success', message: res.message });
        q.refetch();
      },
      onError: (err) => setNotice({ type: 'error', message: getErrorMessage(err, 'Could not run the checks.') }),
    });

  return (
    <section className="panel auto-verify">
      <div className="auto-verify__head">
        <h2 className="panel__title panel__title--sm">Automatic checks</h2>
        {orderStatus === 'Pending' && (
          <button type="button" className="btn btn--ghost btn--sm" onClick={run} disabled={rerun.isPending}>
            <Icon name="refresh" size={16} /> {rerun.isPending ? 'Checking…' : v ? 'Check again' : 'Run checks'}
          </button>
        )}
      </div>
      <Notice notice={notice} onClose={() => setNotice(null)} />
      {q.isError && !d ? (
        <p className="form-alert">{getErrorMessage(q.error, 'Could not load the checks.')}</p>
      ) : !d ? (
        <p className="muted">Loading…</p>
      ) : !v ? (
        <p className="muted">This order has not been checked automatically{orderStatus === 'Pending' ? ' yet.' : ' (it was handled before the automation, or manually).'}</p>
      ) : (
        <>
          <p className={`auto-verify__status auto-verify__status--${v.status}`}>
            <Icon name={v.status === 'failed' ? 'alert' : 'check'} size={18} /> {STATUS_TEXT[v.status] || v.status}
          </p>
          {v.status === 'passed' && BLOCKED_TEXT(v.blockedBy) && <p className="panel__lead">{BLOCKED_TEXT(v.blockedBy)}</p>}
          {v.failures.length > 0 && (
            <ul className="auto-verify__failures">
              {v.failures.map((f) => (
                <li key={f.key}>
                  <strong>{f.message}</strong>
                  <span>Recommended: {f.action}</span>
                </li>
              ))}
            </ul>
          )}
          <ul className="auto-verify__checks">
            {v.checks.map((c) => (
              <li key={c.key} className={c.ok ? 'is-ok' : 'is-bad'} title={c.detail}>
                <Icon name={c.ok ? 'check' : 'close'} size={14} /> {c.label}
              </li>
            ))}
          </ul>
          <p className="auto-meta">
            Checked {v.checkedAt ? formatDateTime(v.checkedAt) : '—'} · {v.attempts} run{v.attempts === 1 ? '' : 's'}
          </p>
        </>
      )}
      {openAlerts.length > 0 && (
        <div className="auto-verify__alerts">
          {openAlerts.map((a) => (
            <p key={a.id} className={`auto-alert-mini auto-alert-mini--${a.priority}`}>
              <strong>{a.title}</strong> — {a.reason} <em>{a.recommendedAction}</em>
            </p>
          ))}
          <Link to="/admin/automation" search={{ tab: 'attention' }} className="auto-inv-link">
            Open “Needs attention”
          </Link>
        </div>
      )}
    </section>
  );
}

export default OrderVerificationPanel;
