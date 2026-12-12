import { useEffect, useRef, useState } from 'react';
import { Link, useLocation } from '@tanstack/react-router';
import { useMutation } from '@tanstack/react-query';
import { askAssistant, getErrorMessage, imageUrl } from '../../services/api.js';
import { SITE } from '../../config/site.js';
import Price from './Price.jsx';

/*
 * AI Boutique Assistant — a floating chat on storefront pages.
 * The server searches the live catalogue first and only then asks Gemini to word the answer, so every
 * product card here is a real, active, in-stock product. On a product page the product id is sent so
 * questions like "what fabric is this?" are answered from that product's own data.
 * The conversation is kept for this browser tab only (sessionStorage) and can be cleared at any time.
 */

const STORE_KEY = 'stitchly_assistant_chat';
const MAX_KEEP = 30; // messages kept in this tab
const HISTORY_SENT = 10; // earlier messages sent for context

const STARTERS = [
  'Lawn suits under Rs 10,000',
  'Something breathable for hot weather',
  'Black outfits in size M',
  'What do you suggest for a wedding?',
];

const STOCK_LABELS = { in_stock: 'In stock', low_stock: 'Few left' };

const loadChat = () => {
  try {
    const saved = JSON.parse(sessionStorage.getItem(STORE_KEY) || '[]');
    return Array.isArray(saved) ? saved : [];
  } catch {
    return [];
  }
};

let nextId = Date.now();
const newId = () => `m${(nextId += 1)}`;


// Lucide icons "sparkles" and "x" (ISC licence), inlined so no icon package needs to be installed
function SparklesIcon() {
  return (
    <svg className="assistant__svg assistant__svg--sparkles" viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" focusable="false">
      <path d="M9.937 15.5A2 2 0 0 0 8.5 14.063l-6.135-1.582a.5.5 0 0 1 0-.962L8.5 9.936A2 2 0 0 0 9.937 8.5l1.582-6.135a.5.5 0 0 1 .963 0L14.063 8.5A2 2 0 0 0 15.5 9.937l6.135 1.581a.5.5 0 0 1 0 .964L15.5 14.063a2 2 0 0 0-1.437 1.437l-1.582 6.135a.5.5 0 0 1-.963 0z" />
      <path d="M20 3v4" />
      <path d="M22 5h-4" />
      <path d="M4 17v2" />
      <path d="M5 18H3" />
    </svg>
  );
}

function CloseIcon() {
  return (
    <svg className="assistant__svg" viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" focusable="false">
      <path d="M18 6 6 18" />
      <path d="m6 6 12 12" />
    </svg>
  );
}

function AssistantProduct({ product, onOpen }) {
  const cover = product.images?.[0];
  return (
    <li className="assistant-product">
      <Link to={`/products/${product._id}`} className="assistant-product__link" onClick={onOpen}>
        <span className="assistant-product__media">
          {cover ? <img src={imageUrl(cover)} alt="" loading="lazy" /> : <span aria-hidden="true">{SITE.name.charAt(0)}</span>}
        </span>
        <span className="assistant-product__body">
          <span className="assistant-product__name">{product.name}</span>
          <Price price={product.price} originalPrice={product.originalPrice} className="assistant-product__price" />
          <span className="assistant-product__meta">
            {[product.fabric, STOCK_LABELS[product.stockStatus]].filter(Boolean).join(' · ')}
          </span>
          {product.matchNote && <span className="assistant-product__note">{product.matchNote}</span>}
        </span>
      </Link>
    </li>
  );
}

function BoutiqueAssistant() {
  const location = useLocation();
  const [open, setOpen] = useState(false);
  const [messages, setMessages] = useState(loadChat);
  const [draft, setDraft] = useState('');
  const [failed, setFailed] = useState(null); // { message, error }
  const listRef = useRef(null);
  const inputRef = useRef(null);

  // The product being viewed, if any (/products/:id)
  const productId = location.pathname.match(/^\/products\/([a-f0-9]{24})\/?$/i)?.[1];

  const ask = useMutation({ mutationFn: askAssistant });

  useEffect(() => {
    try {
      sessionStorage.setItem(STORE_KEY, JSON.stringify(messages.slice(-MAX_KEEP)));
    } catch {
      /* storage full or blocked: the chat still works for this page */
    }
  }, [messages]);

  // Keep the newest message in view
  useEffect(() => {
    if (open && listRef.current) listRef.current.scrollTop = listRef.current.scrollHeight;
  }, [messages, open, ask.isPending, failed]);

  useEffect(() => {
    if (!open) return undefined;
    inputRef.current?.focus();
    const onKey = (e) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [open]);

  const send = (text) => {
    const message = text.trim().slice(0, 500);
    if (!message || ask.isPending) return;
    const history = messages
      .filter((m) => !m.error)
      .slice(-HISTORY_SENT)
      .map((m) => ({ role: m.role, text: m.text, ...(m.role === 'assistant' ? { productIds: (m.products || []).map((p) => p._id) } : {}) }));
    setMessages((list) => [...list, { id: newId(), role: 'user', text: message }]);
    setDraft('');
    setFailed(null);
    ask.mutate(
      { message, history, ...(productId ? { productId } : {}) },
      {
        onSuccess: (data) =>
          setMessages((list) => [
            ...list,
            {
              id: newId(),
              role: 'assistant',
              text: data.text,
              products: data.products || [],
              suggestions: data.suggestions || [],
              notice: data.notice,
              source: data.source,
            },
          ]),
        onError: (error) => setFailed({ message, error: getErrorMessage(error, 'The assistant could not answer just now. Please try again.') }),
      },
    );
  };

  const retry = () => {
    if (!failed) return;
    const { message } = failed;
    // Drop the unanswered question; send() adds it again
    setMessages((list) => (list.at(-1)?.role === 'user' && list.at(-1).text === message ? list.slice(0, -1) : list));
    setTimeout(() => send(message), 0);
  };

  const reset = () => {
    setMessages([]);
    setFailed(null);
    setDraft('');
    ask.reset();
    inputRef.current?.focus();
  };

  const onSubmit = (e) => {
    e.preventDefault();
    send(draft);
  };

  const last = messages.at(-1);
  const followUps = !ask.isPending && !failed && last?.role === 'assistant' ? last.suggestions || [] : [];

  return (
    <div className={`assistant ${open ? 'assistant--open' : ''}`}>
      {open && (
        <section className="assistant__panel" role="dialog" aria-modal="false" aria-labelledby="assistant-title">
          <header className="assistant__head">
            <div>
              <p className="assistant__eyebrow">Stitchly</p>
              <h2 id="assistant-title" className="assistant__title">Boutique Assistant</h2>
            </div>
            <div className="assistant__actions">
              <button type="button" className="assistant__textbtn" onClick={reset} disabled={!messages.length && !failed}>
                New conversation
              </button>
              <button type="button" className="assistant__close" onClick={() => setOpen(false)} aria-label="Close the assistant">
                ×
              </button>
            </div>
          </header>

          <div ref={listRef} className="assistant__log" aria-live="polite" aria-busy={ask.isPending}>
            {!messages.length && (
              <div className="assistant__welcome">
                <p>
                  Ask me about our collection — budget, fabric, colour, size or occasion. I only suggest pieces that are in stock right now.
                </p>
                {productId && <p className="assistant__hint">You can also ask about the piece you are viewing, e.g. “What fabric is this?”</p>}
                <div className="assistant__chips">
                  {(productId ? ['What fabric is this?', 'Which sizes are available?', ...STARTERS.slice(0, 2)] : STARTERS).map((s) => (
                    <button key={s} type="button" className="assistant__chip" onClick={() => send(s)}>
                      {s}
                    </button>
                  ))}
                </div>
              </div>
            )}

            {messages.map((m) => (
              <div key={m.id} className={`assistant-msg assistant-msg--${m.role}`}>
                <p className="assistant-msg__text">{m.text}</p>
                {m.notice && <p className="assistant-msg__notice">{m.notice}</p>}
                {m.products?.length > 0 && (
                  <ul className="assistant-products">
                    {m.products.map((p) => (
                      <AssistantProduct key={p._id} product={p} onOpen={() => window.innerWidth < 640 && setOpen(false)} />
                    ))}
                  </ul>
                )}
              </div>
            ))}

            {ask.isPending && (
              <div className="assistant-msg assistant-msg--assistant assistant-msg--typing" aria-label="The assistant is looking through the collection">
                <span className="assistant-dots" aria-hidden="true">
                  <i />
                  <i />
                  <i />
                </span>
                <span className="assistant-msg__status">Searching the collection…</span>
              </div>
            )}

            {failed && (
              <div className="assistant-msg assistant-msg--error" role="alert">
                <p className="assistant-msg__text">{failed.error}</p>
                <button type="button" className="assistant__textbtn" onClick={retry}>
                  Try again
                </button>
              </div>
            )}

            {followUps.length > 0 && (
              <div className="assistant__chips assistant__chips--follow">
                {followUps.map((s) => (
                  <button key={s} type="button" className="assistant__chip" onClick={() => send(s)}>
                    {s}
                  </button>
                ))}
              </div>
            )}
          </div>

          <form className="assistant__form" onSubmit={onSubmit}>
            <label htmlFor="assistant-input" className="visually-hidden">
              Ask the boutique assistant
            </label>
            <input
              id="assistant-input"
              ref={inputRef}
              className="assistant__input"
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              maxLength={500}
              placeholder="e.g. Cotton kurtas under Rs 5,000"
              autoComplete="off"
            />
            <button type="submit" className="assistant__send" disabled={!draft.trim() || ask.isPending}>
              Send
            </button>
          </form>
        </section>
      )}

      <button
        type="button"
        className="assistant__launcher"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        aria-label={open ? 'Close the boutique assistant' : 'Open the boutique assistant'}
      >
        <span className="assistant__launcher-icon" aria-hidden="true">
          {open ? <CloseIcon /> : <SparklesIcon />}
        </span>
        <span className="assistant__launcher-text">{open ? 'Close' : 'Ask Stitchly'}</span>
      </button>
    </div>
  );
}

export default BoutiqueAssistant;
