import { useEffect } from 'react';
import Icon from './Icon.jsx';

/**
 * Inline success / error banner. Success messages disappear automatically.
 *   <Notice notice={{ type: 'success', message: 'Saved' }} onClose={() => setNotice(null)} />
 */
function Notice({ notice, onClose }) {
  useEffect(() => {
    if (notice?.type !== 'success') return undefined;
    const id = setTimeout(() => onClose?.(), 4000);
    return () => clearTimeout(id);
  }, [notice, onClose]);

  if (!notice?.message) return null;

  return (
    <div className={`notice notice--${notice.type}`} role={notice.type === 'error' ? 'alert' : 'status'}>
      <Icon name={notice.type === 'success' ? 'check' : 'alert'} size={18} />
      <p>{notice.message}</p>
      <button type="button" className="notice__close" onClick={onClose} aria-label="Dismiss">
        <Icon name="close" size={16} />
      </button>
    </div>
  );
}

export default Notice;
