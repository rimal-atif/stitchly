import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useLocation } from '@tanstack/react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { getErrorMessage, getSupportSession, imageUrl, requestSupportHandover, sendSupportMessage } from '../../services/api.js';
import { useAuth } from '../../context/AuthContext.jsx';
import { SITE } from '../../config/site.js';
import Price from './Price.jsx';
import AssistantCheckout from './AssistantCheckout.jsx';
import AssistantCart from './AssistantCart.jsx';
import AssistantOrderAction from './AssistantOrderAction.jsx';
import AssistantReorder from './AssistantReorder.jsx';

/*
 * "Ask Stitchly" — the website support chat (one floating panel; the Chatwoot bubble stays separate).
 *
 * - Stitchly AI answers first: products come from the live catalogue (every card is a real, in-stock product) and
 *   order questions are answered from the logged-in customer's own orders.
 * - The customer can ask for a person at any time ("Talk to our team"). The server opens a Chatwoot conversation
 *   with the chat so far; from then on the AI is paused and the team's replies appear here.
 * - The conversation lives on the server; this browser only keeps the random session token (per login), so the
 *   chat survives page changes and reloads. While a person is involved, the panel checks for replies regularly.
 * - Ordering in the chat ("order the second one"): the server leads the customer through size, quantity and
 *   delivery details to a summary; only "Confirm order" (or a clear yes to the CURRENT summary) places a real
 *   order through the normal order service. See AssistantCheckout.jsx and server/services/supportCheckoutService.js.
 */

const TOKEN_PREFIX = 'stitchly_support_session';
const OLD_CHAT_KEY = 'stitchly_assistant_chat'; // the previous tab-only chat history
// Set when a guest taps "Log in to continue" in the chat: after that login, the same conversation continues
const CARRY_KEY = 'stitchly_support_carry';
const ACTIVE_CHECKOUT = ['collecting', 'confirming', 'placing'];
const MAX_TEXT = 1000;
const HUMAN_STATES = ['handover_requested', 'human_active'];
const TEAM_CHIP = 'Talk to our team about this order';

const STARTERS = [
  'Lawn suits under Rs 10,000',
  'Something breathable for hot weather',
  'Black outfits in size M',
  'Where is my order?',
];

const STOCK_LABELS = { in_stock: 'In stock', low_stock: 'Few left' };
const STATUS_CLASS = { Pending: 'wait', Confirmed: 'wait', Preparing: 'wait', Shipped: 'go', Delivered: 'done', Cancelled: 'stop' };

const tokenKey = (user) => `${TOKEN_PREFIX}:${user?._id || 'guest'}`;
const readToken = (key) => {
  try {
    return localStorage.getItem(key) || null;
  } catch {
    return null;
  }
};
const writeToken = (key, value) => {
  try {
    if (value) localStorage.setItem(key, value);
    else localStorage.removeItem(key);
  } catch {
    /* storage blocked: the chat still works until the page is reloaded */
  }
};
const newClientId = () =>
  (globalThis.crypto?.randomUUID?.() || `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`).replace(/[^A-Za-z0-9_-]/g, '');

const fmtDate = (d) => (d ? new Date(d).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }) : '');

// Merges server messages into the cached list by sequence number
const mergeMessages = (old = [], incoming = []) => {
  const bySeq = new Map(old.map((m) => [m.seq, m]));
  for (const m of incoming) bySeq.set(m.seq, m);
  return [...bySeq.values()].sort((a, b) => a.seq - b.seq);
};

// "Amna" -> "Amna · Stitchly team"; a name that already says Stitchly is shown as it is
const teamLabel = (name) => (!name ? 'Stitchly team' : /stitchly/i.test(name) ? name : `${name} · Stitchly team`);

const isSessionError = (error) => error?.response?.status === 403 && Boolean(error.response.data?.errors?.session);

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

function AssistantProduct({ product, onOpen, onOrder, onAdd, busy }) {
  const cover = product.images?.[0];
  return (
    <li className={`assistant-product ${onOrder ? 'assistant-product--orderable' : ''}`}>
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
      {(onOrder || onAdd) && (
        <div className="assistant-product__buttons">
          {onAdd && (
            <button type="button" className="assistant-product__order assistant-product__add" disabled={busy} onClick={() => onAdd(product)}>
              Add to cart
            </button>
          )}
          {onOrder && (
            <button type="button" className="assistant-product__order" disabled={busy} onClick={() => onOrder(product)}>
              Order this
            </button>
          )}
        </div>
      )}
    </li>
  );
}

function AssistantOrder({ order, onOpen, onView, busy }) {
  return (
    <li className={`assistant-order ${order.lines ? 'assistant-order--detail' : ''}`}>
      <div className="assistant-order__top">
        <span className="assistant-order__number">{order.orderNumber}</span>
        <span className={`assistant-order__status assistant-order__status--${STATUS_CLASS[order.status] || 'wait'}`}>{order.status}</span>
      </div>
      <p className="assistant-order__meta">
        Placed {fmtDate(order.placedAt)} · {order.itemCount} item{order.itemCount === 1 ? '' : 's'} · {order.totalText}
      </p>
      {order.lines?.length > 0 && (
        <ul className="assistant-order__lines">
          {order.lines.map((l, i) => (
            <li key={i}>
              {l.image ? <img src={imageUrl(l.image)} alt="" loading="lazy" /> : <span className="assistant-order__noimg" />}
              <span>
                <strong>{l.name}</strong>
                <small>{[l.size && `Size ${l.size}`, l.color, `Qty ${l.quantity}`].filter(Boolean).join(' · ')} · Rs {Number(l.lineTotal).toLocaleString('en-PK')}</small>
              </span>
            </li>
          ))}
        </ul>
      )}
      {order.lines && (
        <p className="assistant-order__meta">
          {order.paymentMethod} · Delivery {order.deliveryCharges ? `Rs ${Number(order.deliveryCharges).toLocaleString('en-PK')}` : 'free'}
          {order.delivery ? ` · To ${[order.delivery.street, order.delivery.city].filter(Boolean).join(', ')}${order.delivery.phone ? ` (${order.delivery.phone})` : ''}` : ''}
        </p>
      )}
      {!order.lines && order.items?.length > 0 && (
        <p className="assistant-order__items">
          {order.items.join(', ')}
          {order.itemCount > order.items.length ? '…' : ''}
        </p>
      )}
      {(order.courier || order.trackingNumber) && (
        <p className="assistant-order__meta">{[order.courier, order.trackingNumber && `Tracking ${order.trackingNumber}`].filter(Boolean).join(' · ')}</p>
      )}
      <div className="assistant-order__links">
        {onView && (
          <button type="button" className="assistant-order__link" disabled={busy} onClick={onView}>
            View details
          </button>
        )}
        <Link to="/my-orders" className="assistant-order__link" onClick={onOpen}>
          View in My Orders
        </Link>
      </div>
    </li>
  );
}

function HandoverForm({ guest, busy, error, onSubmit, onCancel }) {
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [reason, setReason] = useState('');
  return (
    <form
      className="assistant-handover"
      onSubmit={(e) => {
        e.preventDefault();
        onSubmit({ ...(guest ? { name: name.trim(), email: email.trim() } : {}), reason: reason.trim() });
      }}
    >
      <p className="assistant-handover__title">Talk to the Stitchly team</p>
      <p className="assistant-handover__text">
        A person from our team will reply here in this chat. They will see this conversation, so you don&apos;t have to repeat yourself.
      </p>
      {guest && (
        <>
          <label className="assistant-handover__label" htmlFor="handover-name">
            Your name <span>(optional)</span>
          </label>
          <input id="handover-name" className="assistant__input" value={name} onChange={(e) => setName(e.target.value)} maxLength={80} autoComplete="name" />
          <label className="assistant-handover__label" htmlFor="handover-email">
            Email <span>(optional — so the team can answer by email if you leave)</span>
          </label>
          <input id="handover-email" type="email" className="assistant__input" value={email} onChange={(e) => setEmail(e.target.value)} maxLength={120} autoComplete="email" />
        </>
      )}
      <label className="assistant-handover__label" htmlFor="handover-reason">
        What do you need help with? <span>(optional)</span>
      </label>
      <textarea id="handover-reason" className="assistant__input assistant-handover__reason" value={reason} onChange={(e) => setReason(e.target.value)} maxLength={300} rows={2} />
      {error && (
        <p className="assistant-handover__error" role="alert">
          {error}
        </p>
      )}
      <div className="assistant-handover__actions">
        <button type="submit" className="assistant__send" disabled={busy}>
          {busy ? 'Connecting…' : 'Connect me'}
        </button>
        <button type="button" className="assistant__textbtn" onClick={onCancel} disabled={busy}>
          Not now
        </button>
      </div>
    </form>
  );
}

function BoutiqueAssistant() {
  const location = useLocation();
  const { user } = useAuth();
  const queryClient = useQueryClient();
  const storageKey = tokenKey(user);
  const [tokenState, setTokenState] = useState(() => ({ key: storageKey, token: readToken(storageKey) }));
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState('');
  const [outgoing, setOutgoing] = useState(null); // { clientId, text, productId } while being sent
  const [failed, setFailed] = useState(null); // { clientId, text, productId, error }
  const [handoverOpen, setHandoverOpen] = useState(false);
  const [notice, setNotice] = useState('');
  const [seenSeq, setSeenSeq] = useState(0);
  const [pageVisible, setPageVisible] = useState(() => typeof document === 'undefined' || document.visibilityState === 'visible');
  const listRef = useRef(null);
  const inputRef = useRef(null);

  // Logging in or out switches to that login's own conversation. Exception: a guest who tapped "Log in to
  // continue" while ordering keeps the same chat (the server then links it to the account).
  if (tokenState.key !== storageKey) {
    let carried = null;
    try {
      if (user && tokenState.key === tokenKey(null) && tokenState.token && sessionStorage.getItem(CARRY_KEY) === tokenState.token && !readToken(storageKey)) {
        carried = tokenState.token;
        writeToken(storageKey, carried);
        writeToken(tokenState.key, null);
      }
      sessionStorage.removeItem(CARRY_KEY);
    } catch {
      /* storage unavailable: start a fresh chat */
    }
    setTokenState({ key: storageKey, token: carried || readToken(storageKey) });
    setFailed(null);
    setOutgoing(null);
    setHandoverOpen(false);
  }
  const sessionToken = tokenState.key === storageKey ? tokenState.token : null;

  // The product being viewed, if any (/products/:id)
  const productId = location.pathname.match(/^\/products\/([a-f0-9]{24})\/?$/i)?.[1];

  useEffect(() => {
    try {
      sessionStorage.removeItem(OLD_CHAT_KEY);
    } catch {
      /* ignore */
    }
    const onVisibility = () => setPageVisible(document.visibilityState === 'visible');
    document.addEventListener('visibilitychange', onVisibility);
    return () => document.removeEventListener('visibilitychange', onVisibility);
  }, []);

  const setSessionToken = useCallback(
    (token) => {
      writeToken(storageKey, token);
      setTokenState({ key: storageKey, token });
    },
    [storageKey],
  );

  const forgetSession = useCallback(
    (message) => {
      setSessionToken(null);
      setNotice(message || '');
    },
    [setSessionToken],
  );

  const sessionQuery = useQuery({
    queryKey: ['support-session', storageKey, sessionToken],
    enabled: Boolean(sessionToken),
    queryFn: () => getSupportSession({ sessionToken, seen: open && pageVisible }),
    retry: (count, error) => !isSessionError(error) && count < 1,
    staleTime: 2000,
    // While a person is involved, check for replies: often when the chat is open, rarely when it is closed.
    // The team can also join by themselves, so an open chat with the assistant checks now and then as well.
    refetchInterval: (query) => {
      const data = query.state.data;
      if (!HUMAN_STATES.includes(data?.state) && !data?.handoverQueued) return open && pageVisible && data?.messages?.length ? 15000 : false;
      if (!pageVisible) return 60000;
      return open ? 5000 : 20000;
    },
  });

  // A conversation that belongs to another login or no longer exists: start afresh
  const sessionGone = sessionQuery.isError && isSessionError(sessionQuery.error);
  useEffect(() => {
    if (sessionGone) forgetSession(sessionQuery.error.response.data.message);
  }, [sessionGone, sessionQuery.error, forgetSession]);

  const session = sessionToken ? sessionQuery.data : null;
  const messages = useMemo(() => session?.messages || [], [session]);
  const state = session?.state || 'ai_active';
  const humanMode = HUMAN_STATES.includes(state);
  const handoverAvailable = session ? session.handoverAvailable : true;

  // Applies a server answer: stores a new token, merges the new messages into the cache
  const applyResult = (data) => {
    const token = data.sessionToken || sessionToken;
    queryClient.setQueryData(['support-session', storageKey, token], (old) => ({
      ...(old || {}),
      state: data.state,
      agentName: data.agentName,
      handoverAvailable: data.handoverAvailable,
      handoverQueued: data.handoverQueued,
      checkout: data.checkout,
      cartAction: data.cartAction,
      orderAction: data.orderAction,
      reorderAction: data.reorderAction,
      messages: mergeMessages(old?.messages, data.messages),
    }));
    // The assistant changed the real cart: the website's bag reloads it from the server at once
    if (user?._id && data.messages?.some((m) => m.cartChanged)) queryClient.invalidateQueries({ queryKey: ['customer', user._id, 'cart'] });
    if (token !== sessionToken) setSessionToken(token);
  };

  const send = useMutation({ mutationFn: sendSupportMessage });
  const handover = useMutation({ mutationFn: requestSupportHandover });

  const deliver = (item) => {
    setOutgoing(item);
    setFailed(null);
    setNotice('');
    send.mutate(
      {
        sessionToken,
        text: item.text,
        clientId: item.clientId,
        ...(item.productId ? { productId: item.productId } : {}),
        ...(item.action ? { action: item.action } : {}),
      },
      {
        onSuccess: (data) => {
          applyResult(data);
          setOutgoing(null);
        },
        onError: (error) => {
          setOutgoing(null);
          if (isSessionError(error)) {
            forgetSession(error.response.data.message);
            setFailed({ ...item, clientId: newClientId(), error: 'Please send it again.' });
            return;
          }
          setFailed({ ...item, error: getErrorMessage(error, 'Please try again.') });
        },
      },
    );
  };

  const submitText = (text) => {
    const clean = text.trim().slice(0, MAX_TEXT);
    if (!clean || send.isPending) return;
    setDraft('');
    deliver({ clientId: newClientId(), text: clean, productId: humanMode ? undefined : productId });
  };

  const retry = () => failed && deliver(failed); // same clientId: the server never stores it twice

  // An ordering button: the label is shown as the customer's message, the action tells the server exactly what
  const act = (type, value, label) => {
    if (send.isPending || humanMode) return;
    deliver({ clientId: newClientId(), text: label, productId, action: { type, value: value === undefined ? '' : String(value) } });
  };
  const orderProduct = (product) => act('order_product', product._id, `I'd like to order ${product.name}`);
  const addProduct = (product) => act('cart_add_product', product._id, `Add ${product.name} to my cart`);
  const rememberCarry = () => {
    try {
      if (sessionToken) sessionStorage.setItem(CARRY_KEY, sessionToken);
    } catch {
      /* ignore */
    }
    closeOnMobile();
  };

  const startHandover = (details) => {
    handover.mutate(
      { sessionToken, ...details },
      {
        onSuccess: (data) => {
          applyResult(data);
          setHandoverOpen(false);
        },
        onError: (error) => {
          if (isSessionError(error)) forgetSession(error.response.data.message);
        },
      },
    );
  };

  const reset = () => {
    forgetSession('');
    setFailed(null);
    setDraft('');
    setHandoverOpen(false);
    send.reset();
    handover.reset();
    inputRef.current?.focus();
  };

  // Unread replies from the team while the panel is closed
  const lastSeq = messages.at(-1)?.seq || 0;
  useEffect(() => {
    if (open) setSeenSeq(lastSeq);
  }, [open, lastSeq]);
  const unread = !open && messages.some((m) => m.seq > seenSeq && (m.role === 'agent' || m.role === 'system'));

  // Keep the newest message in view
  useEffect(() => {
    if (open && listRef.current) listRef.current.scrollTop = listRef.current.scrollHeight;
  }, [messages, open, outgoing, failed, handoverOpen]);

  useEffect(() => {
    if (!open) return undefined;
    inputRef.current?.focus();
    const onKey = (e) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [open]);

  const closeOnMobile = () => window.innerWidth < 640 && setOpen(false);
  const last = messages.at(-1);
  const canAskForTeam = handoverAvailable && !humanMode && !handoverOpen;
  const followUps = (!outgoing && !failed && !humanMode && !handoverOpen && last?.role === 'ai' ? last.suggestions || [] : []).filter((s) => s !== TEAM_CHIP || canAskForTeam);
  const loading = Boolean(sessionToken) && sessionQuery.isPending;
  const checkoutState = session?.checkout;
  const checkoutOpen = ACTIVE_CHECKOUT.includes(checkoutState?.status);
  const lastCheckoutSeq = [...messages].reverse().find((m) => m.checkout)?.seq;
  // Only the newest ordering card is live, and a summary only while it is the current one
  const checkoutActive = (m) =>
    !humanMode &&
    !outgoing &&
    m.seq === lastCheckoutSeq &&
    (m.checkout.step === 'summary' ? checkoutState?.status === 'confirming' && checkoutState?.version === m.checkout.version : checkoutOpen);

  // Cart cards: only the newest is live; a question card only while it is the open action on the server
  const lastCartSeq = [...messages].reverse().find((m) => m.cart)?.seq;
  const cartActive = (m) =>
    !humanMode && !outgoing && m.seq === lastCartSeq && (m.cart.step === 'cart' || m.cart.version == null || session?.cartAction?.version === m.cart.version);

  // Order cancel/change cards: live only while they are the open action on the server (same version)
  const lastOrderSeq = [...messages].reverse().find((m) => m.orderAction)?.seq;
  const orderActive = (m) => !humanMode && !outgoing && m.seq === lastOrderSeq && session?.orderAction?.version === m.orderAction.version;

  // Reorder cards: the newest history card stays usable; a summary only while it is the open action on the server
  const lastReorderSeq = [...messages].reverse().find((m) => m.reorder)?.seq;
  const reorderActive = (m) =>
    !humanMode && !outgoing && m.seq === lastReorderSeq && (m.reorder.step === 'history' || session?.reorderAction?.version === m.reorder.version);

  return (
    <div className={`assistant ${open ? 'assistant--open' : ''}`}>
      {open && (
        <section className="assistant__panel" role="dialog" aria-modal="false" aria-labelledby="assistant-title">
          <header className="assistant__head">
            <div>
              <p className="assistant__eyebrow">{humanMode ? 'Stitchly team' : 'Stitchly AI'}</p>
              <h2 id="assistant-title" className="assistant__title">
                {humanMode ? 'Customer support' : 'Boutique Assistant'}
              </h2>
            </div>
            <div className="assistant__actions">
              {!humanMode && (
                <button type="button" className="assistant__textbtn" onClick={reset} disabled={!messages.length && !failed}>
                  New conversation
                </button>
              )}
              <button type="button" className="assistant__close" onClick={() => setOpen(false)} aria-label="Close the chat">
                ×
              </button>
            </div>
          </header>

          {state === 'handover_requested' && (
            <p className="assistant__banner" role="status">
              <span className="assistant__pulse" aria-hidden="true" />
              Waiting for a team member — they will reply here. The AI assistant is paused.
            </p>
          )}
          {state === 'human_active' && (
            <p className="assistant__banner assistant__banner--live" role="status">
              <span className="assistant__pulse" aria-hidden="true" />
              {session?.agentName ? `${teamLabel(session.agentName).replace(' · Stitchly team', ' from Stitchly')} is chatting with you.` : 'A Stitchly team member is chatting with you.'}
            </p>
          )}
          {session?.handoverQueued && (
            <p className="assistant__banner assistant__banner--warn" role="status">
              Our support system is briefly unreachable. Your messages are saved and will be delivered automatically.
            </p>
          )}

          <div ref={listRef} className="assistant__log" aria-live="polite" aria-busy={send.isPending}>
            {notice && <p className="assistant-msg assistant-msg--system">{notice}</p>}

            {loading && (
              <div className="assistant-msg assistant-msg--assistant assistant-msg--typing">
                <span className="assistant-msg__status">Loading your conversation…</span>
              </div>
            )}

            {sessionQuery.isError && !sessionGone && !session && (
              <div className="assistant-msg assistant-msg--error" role="alert">
                <p className="assistant-msg__text">{getErrorMessage(sessionQuery.error, 'Your conversation could not be loaded.')}</p>
                <button type="button" className="assistant__textbtn" onClick={() => sessionQuery.refetch()}>
                  Try again
                </button>
              </div>
            )}

            {!loading && !messages.length && (
              <div className="assistant__welcome">
                <p>
                  Hi! I&apos;m <strong>Stitchly AI</strong>, the boutique&apos;s assistant. Ask me about our collection — budget, fabric, colour, size or occasion —{' '}
                  {user ? 'or about your orders' : 'or log in to ask about your orders'}. I only suggest pieces that are in stock right now.
                </p>
                {handoverAvailable && <p className="assistant__hint">Prefer a person? Choose “Talk to our team” at any time. Our team can read this chat and may join to help.</p>}
                {productId && <p className="assistant__hint">You can also ask about the piece you are viewing, e.g. “What fabric is this?”</p>}
                <div className="assistant__chips">
                  {(productId ? ['What fabric is this?', 'Which sizes are available?', ...STARTERS.slice(0, 2)] : STARTERS).map((s) => (
                    <button key={s} type="button" className="assistant__chip" onClick={() => submitText(s)}>
                      {s}
                    </button>
                  ))}
                </div>
              </div>
            )}

            {messages.map((m) => {
              if (m.role === 'system') {
                return (
                  <p key={m.seq} className="assistant-msg assistant-msg--system">
                    {m.text}
                  </p>
                );
              }
              const role = m.role === 'customer' ? 'user' : m.role === 'agent' ? 'agent' : 'assistant';
              return (
                <div key={m.seq} className={`assistant-msg assistant-msg--${role}`}>
                  {m.role === 'ai' && <span className="assistant-msg__who">Stitchly AI</span>}
                  {m.role === 'agent' && <span className="assistant-msg__who">{teamLabel(m.agentName)}</span>}
                  {m.text && <p className="assistant-msg__text">{m.text}</p>}
                  {m.attachments?.map((a) => (
                    <a key={a.url} className="assistant-msg__attachment" href={a.url} target="_blank" rel="noopener noreferrer">
                      {a.name}
                    </a>
                  ))}
                  {m.pending && <span className="assistant-msg__queued">Saved — will be delivered</span>}
                  {m.notice && <p className="assistant-msg__notice">{m.notice}</p>}
                  {m.checkout && (
                    <AssistantCheckout
                      step={m.checkout}
                      active={checkoutActive(m)}
                      busy={send.isPending}
                      act={act}
                      loggedIn={Boolean(user)}
                      onNavigate={m.checkout.step === 'login' ? rememberCarry : closeOnMobile}
                    />
                  )}
                  {m.cart && (
                    <AssistantCart
                      card={m.cart}
                      active={cartActive(m)}
                      busy={send.isPending}
                      act={act}
                      loggedIn={Boolean(user)}
                      onNavigate={closeOnMobile}
                      onLogin={rememberCarry}
                    />
                  )}
                  {m.orderAction && m.orderAction.step !== 'done' && m.orderAction.step !== 'closed' && m.orderAction.step !== 'hint' && (
                    <AssistantOrderAction card={m.orderAction} active={orderActive(m)} busy={send.isPending} act={act} />
                  )}
                  {m.reorder && m.reorder.step !== 'closed' && <AssistantReorder card={m.reorder} active={reorderActive(m)} busy={send.isPending} act={act} />}
                  {m.loginRequired && !user && m.checkout?.step !== 'login' && m.cart?.step !== 'login' && (
                    <Link to="/login" className="assistant-msg__login" onClick={closeOnMobile}>
                      Log in to check your orders
                    </Link>
                  )}
                  {m.products?.length > 0 && (
                    <ul className="assistant-products">
                      {m.products.map((p) => (
                        <AssistantProduct
                          key={p._id}
                          product={p}
                          onOpen={closeOnMobile}
                          busy={send.isPending}
                          onOrder={!humanMode && p.orderable !== false && p.stockStatus !== 'out_of_stock' && m.seq === last?.seq ? orderProduct : undefined}
                          onAdd={!humanMode && p.orderable !== false && p.stockStatus !== 'out_of_stock' && m.seq === last?.seq ? addProduct : undefined}
                        />
                      ))}
                    </ul>
                  )}
                  {m.orders?.length > 0 && (
                    <ul className="assistant-orders">
                      {m.orders.map((o, i) => (
                        <AssistantOrder
                          key={o.orderNumber}
                          order={o}
                          onOpen={closeOnMobile}
                          busy={send.isPending}
                          onView={m.orderList && !o.lines && !humanMode ? () => act('order_view', `${m.orderList}:${i}`, `Show order ${o.orderNumber}`) : undefined}
                        />
                      ))}
                    </ul>
                  )}
                  {m.handoverOffered && canAskForTeam && m.seq === last?.seq && (
                    <button type="button" className="assistant__handover-btn" onClick={() => setHandoverOpen(true)}>
                      Talk to our team
                    </button>
                  )}
                </div>
              );
            })}

            {outgoing && (
              <div className="assistant-msg assistant-msg--user assistant-msg--sending">
                <p className="assistant-msg__text">{outgoing.text}</p>
              </div>
            )}

            {outgoing && !humanMode && (
              <div className="assistant-msg assistant-msg--assistant assistant-msg--typing" aria-label="Stitchly AI is looking into it">
                <span className="assistant-dots" aria-hidden="true">
                  <i />
                  <i />
                  <i />
                </span>
                <span className="assistant-msg__status">Stitchly AI is looking into it…</span>
              </div>
            )}

            {failed && (
              <div className="assistant-msg assistant-msg--error" role="alert">
                <p className="assistant-msg__text">
                  “{failed.text.length > 80 ? `${failed.text.slice(0, 80)}…` : failed.text}” was not sent. {failed.error}
                </p>
                <button type="button" className="assistant__textbtn" onClick={retry}>
                  Try again
                </button>
              </div>
            )}

            {handoverOpen && (
              <HandoverForm
                guest={!user}
                busy={handover.isPending}
                error={handover.isError ? getErrorMessage(handover.error, 'We could not connect you just now. Please try again.') : ''}
                onSubmit={startHandover}
                onCancel={() => {
                  setHandoverOpen(false);
                  handover.reset();
                }}
              />
            )}

            {followUps.length > 0 && (
              <div className="assistant__chips assistant__chips--follow">
                {followUps.map((s) => (
                  <button key={s} type="button" className="assistant__chip" onClick={() => (s === TEAM_CHIP ? setHandoverOpen(true) : submitText(s))}>
                    {s}
                  </button>
                ))}
              </div>
            )}
          </div>

          {canAskForTeam && (
            <button type="button" className="assistant__team-link" onClick={() => setHandoverOpen(true)}>
              Talk to our team
            </button>
          )}

          <form
            className="assistant__form"
            onSubmit={(e) => {
              e.preventDefault();
              submitText(draft);
            }}
          >
            <label htmlFor="assistant-input" className="visually-hidden">
              {humanMode ? 'Message the Stitchly team' : 'Ask the boutique assistant'}
            </label>
            <input
              id="assistant-input"
              ref={inputRef}
              className="assistant__input"
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              maxLength={MAX_TEXT}
              placeholder={humanMode ? 'Write to the Stitchly team…' : 'e.g. Cotton kurtas under Rs 5,000'}
              autoComplete="off"
            />
            <button type="submit" className="assistant__send" disabled={!draft.trim() || send.isPending}>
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
        aria-label={open ? 'Close the chat' : unread ? 'Open the chat — new reply from the Stitchly team' : 'Open the Stitchly chat'}
      >
        <span className="assistant__launcher-icon" aria-hidden="true">
          {open ? <CloseIcon /> : <SparklesIcon />}
        </span>
        <span className="assistant__launcher-text">{open ? 'Close' : 'Ask Stitchly'}</span>
        {unread && <span className="assistant__unread" aria-hidden="true" />}
      </button>
    </div>
  );
}

export default BoutiqueAssistant;
