import Modal from './Modal.jsx';

/**
 * Asks the admin to confirm a destructive action (used instead of window.confirm).
 */
function ConfirmDialog({ open, title, message, confirmLabel = 'Delete', loading = false, error = '', onConfirm, onCancel }) {
  return (
    <Modal
      open={open}
      title={title}
      onClose={loading ? undefined : onCancel}
      size="sm"
      footer={
        <>
          <button type="button" className="btn btn--ghost btn--sm" onClick={onCancel} disabled={loading}>
            Cancel
          </button>
          <button type="button" className="btn btn--danger btn--sm" onClick={onConfirm} disabled={loading}>
            {loading ? 'Please wait…' : confirmLabel}
          </button>
        </>
      }
    >
      <p className="confirm__message">{message}</p>
      {error && (
        <div className="form-alert" role="alert">
          {error}
        </div>
      )}
    </Modal>
  );
}

export default ConfirmDialog;
