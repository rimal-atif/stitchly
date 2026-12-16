import { useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import { createWhatsAppCode, getErrorMessage } from '../services/api.js';

// /whatsapp — customers only (CustomerRoute): a one-time code that connects their WhatsApp chat with Stitchly to this
// account, so the assistant there can show their cart and orders. The chat itself stays in WhatsApp.
function WhatsAppConnect() {
  const [copied, setCopied] = useState(false);
  const code = useMutation({ mutationFn: createWhatsAppCode, onSuccess: () => setCopied(false) });
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(code.data.code);
      setCopied(true);
    } catch {
      setCopied(false); // the code can still be selected and copied by hand
    }
  };
  const until = code.data && new Date(code.data.expiresAt).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });

  return (
    <section className="store-section">
      <div className="container account">
        <div className="account__head">
          <div>
            <p className="eyebrow">WhatsApp</p>
            <h1 className="account__title">Connect your WhatsApp chat</h1>
          </div>
        </div>
        <div className="account-card whatsapp-connect">
          <p>Send this code in your WhatsApp chat with Stitchly. The assistant there can then help you with your own cart and orders.</p>
          {code.data ? (
            <>
              <p className="whatsapp-connect__code" aria-live="polite">{code.data.code}</p>
              <div className="account-actions">
                <button type="button" className="btn btn--primary" onClick={copy}>
                  {copied ? 'Copied' : 'Copy code'}
                </button>
                <button type="button" className="btn btn--ghost" onClick={() => code.mutate()} disabled={code.isPending}>
                  New code
                </button>
              </div>
              <p className="field__hint">Works once, until {until}. The chat stays connected for 30 days; write “disconnect” there to end it.</p>
            </>
          ) : (
            <button type="button" className="btn btn--primary" onClick={() => code.mutate()} disabled={code.isPending}>
              {code.isPending ? 'One moment…' : 'Show my code'}
            </button>
          )}
          {code.isError && <p className="field__error" role="alert">{getErrorMessage(code.error, 'The code could not be created. Please try again.')}</p>}
          <p className="whatsapp-connect__warn">Never give this code to anyone, or send it to another number: it opens your cart and orders.</p>
        </div>
      </div>
    </section>
  );
}

export default WhatsAppConnect;
