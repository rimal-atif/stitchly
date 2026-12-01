import { useEffect, useState } from 'react';
import { getHealth } from '../services/api.js';

/**
 * Calls GET /api/health and shows whether the Express backend is reachable.
 * `compact` renders a small one-line version (used in the footer).
 */
function BackendStatus({ compact = false }) {
  const [state, setState] = useState({ status: 'loading', data: null, error: null });

  useEffect(() => {
    let cancelled = false;
    getHealth()
      .then((data) => {
        if (!cancelled) setState({ status: 'connected', data, error: null });
      })
      .catch((err) => {
        if (!cancelled) setState({ status: 'error', data: null, error: err.message });
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const { status, data, error } = state;

  return (
    <div className={`status status--${status} ${compact ? 'status--compact' : ''}`} role="status" aria-live="polite">
      <span className="status__dot" />
      {status === 'loading' && <span>Checking backend connection…</span>}
      {status === 'connected' && (
        <span>
          <strong>Backend Connected</strong>
          {!compact && (
            <>
              {' '}
              · {data.environment} · database {data.database}
            </>
          )}
        </span>
      )}
      {status === 'error' && (
        <span>
          <strong>Backend Not Connected</strong>
          {!compact && <> · {error}</>}
        </span>
      )}
    </div>
  );
}

export default BackendStatus;
