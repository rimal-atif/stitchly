import { useEffect, useRef, useState } from 'react';
import { Link } from '@tanstack/react-router';
import Icon from './Icon.jsx';

/*
 * A change the assistant has prepared: what it is about, now → then, what it causes, and the two buttons. Only a press of
 * "Confirm Action" carries it out, and the server decides whether it still may. The state shown (waiting, done, cancelled,
 * expired …) and the result always come from the server, so a refreshed page shows the same.
 */
const HEADINGS = {
  executing: 'Being carried out',
  succeeded: 'Done',
  failed: 'Not carried out',
  stale: 'Not carried out: the record changed',
  unverified: 'Please check this record',
  cancelled: 'Cancelled',
  expired: 'Expired',
};
const TONES = { succeeded: 'good', failed: 'bad', stale: 'bad', unverified: 'bad' };

const secondsLeft = (deadline) => Math.max(0, Math.ceil((deadline - Date.now()) / 1000));

/** Seconds until `deadline`; counts only while `running`. */
function useCountdown(deadline, running) {
  const [left, setLeft] = useState(() => secondsLeft(deadline));
  useEffect(() => {
    if (!running) return undefined;
    const tick = () => setLeft(secondsLeft(deadline));
    tick();
    const timer = setInterval(tick, 1000);
    return () => clearInterval(timer);
  }, [deadline, running]);
  return left;
}

/** `actions`: { press(operation, confirmationId), running: { operation, id } | null, problem: { id, text } | null } */
function AssistantAction({ block, actions }) {
  const c = block.confirmation;
  const left = useCountdown(c?.deadline || 0, c?.status === 'pending');
  const status = c?.status === 'pending' && left <= 0 ? 'expired' : c?.status;
  const running = actions.running?.id === block.confirmationId ? actions.running.operation : '';
  const busy = Boolean(actions.running); // one at a time, whichever card it belongs to
  const problem = actions.problem?.id === block.confirmationId ? actions.problem.text : '';
  const outcome = useRef(null);
  const pressed = useRef(false);

  // The button that was pressed disappears; the keyboard and screen reader continue at the result
  useEffect(() => {
    if (pressed.current && status !== 'pending' && !running) {
      pressed.current = false;
      outcome.current?.focus({ preventScroll: true });
    }
  }, [status, running]);

  const press = (operation) => {
    pressed.current = true;
    actions.press(operation, block.confirmationId);
  };

  return (
    <section className={`assist-card assist-action ${status === 'pending' ? 'is-open' : ''}`} aria-label={block.title}>
      <div className="assist-action__head">
        <h3 className="assist-card__title">{block.title}</h3>
        {status === 'pending' && (
          <span className={`assist-action__time ${left <= 60 ? 'is-short' : ''}`}>
            Expires in {Math.floor(left / 60)}:{String(left % 60).padStart(2, '0')}
          </span>
        )}
      </div>

      <dl className="assist-action__facts">
        <div>
          <dt>{block.target.label}</dt>
          <dd>{block.target.link?.to?.startsWith('/admin/') ? <Link to={block.target.link.to}>{block.target.value}</Link> : block.target.value}</dd>
        </div>
        {block.facts.map((f) => (
          <div key={f.label}>
            <dt>{f.label}</dt>
            <dd>{f.value}</dd>
          </div>
        ))}
      </dl>

      <table className="assist-action__changes">
        <thead>
          <tr>
            <th scope="col">Change</th>
            <th scope="col">Current</th>
            <th scope="col">Proposed</th>
          </tr>
        </thead>
        <tbody>
          {block.changes.map((change) => (
            <tr key={change.label} className={change.from === change.to ? 'is-same' : ''}>
              <th scope="row">{change.label}</th>
              <td>{change.from}</td>
              <td>{change.from === change.to ? `${change.to} (no change)` : <strong>{change.to}</strong>}</td>
            </tr>
          ))}
        </tbody>
      </table>

      <div className="assist-action__impact">
        {block.impact.map((text) => (
          <p key={text}>{text}</p>
        ))}
        {block.warnings.map((text) => (
          <p key={text} className="assist-action__warning">
            <Icon name="alert" size={15} />
            <span>{text}</span>
          </p>
        ))}
      </div>

      {status !== 'pending' && (
        <div ref={outcome} tabIndex={-1} role="status" className={`assist-action__result ${TONES[status] ? `is-${TONES[status]}` : ''}`}>
          <strong>{(status === 'cancelled' && block.dismiss?.heading) || HEADINGS[status] || 'No longer available'}</strong>
          <p>{c?.result || (status === 'expired' ? 'This confirmation has expired. Nothing was changed.' : 'This preview can no longer be used.')}</p>
        </div>
      )}
      {problem && status !== 'succeeded' && status !== 'cancelled' && (
        <p className="assist-action__problem" role="alert">
          {problem}
        </p>
      )}

      {status === 'pending' && (
        <div className="assist-action__buttons">
          <button type="button" className="btn btn--primary btn--sm" disabled={busy} onClick={() => press('confirm')}>
            {running === 'confirm' ? 'Working…' : 'Confirm Action'}
          </button>
          <button type="button" className="btn btn--ghost btn--sm" disabled={busy} onClick={() => press('cancel')}>
            {block.dismiss?.button || (running === 'cancel' ? 'Cancelling…' : 'Cancel')}
          </button>
        </div>
      )}
      {(c?.canRenew || status === 'expired') && (
        <div className="assist-action__buttons">
          <button type="button" className="btn btn--ghost btn--sm" disabled={busy} onClick={() => press('renew')}>
            {running === 'renew' ? 'Preparing…' : 'New preview'}
          </button>
        </div>
      )}
    </section>
  );
}

export default AssistantAction;
