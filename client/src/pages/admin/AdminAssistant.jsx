import { useEffect, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import Icon from '../../components/admin/Icon.jsx';
import AssistantMessage from '../../components/admin/AssistantAnswer.jsx';
import useUrlSearchParams from '../../hooks/useUrlSearchParams.js';
import { useAskAssistantMutation, useAssistantButtonMutation } from '../../hooks/useAdminMutations.js';
import { getAssistantInfo, getAssistantSession, getAssistantSessions, getErrorMessage } from '../../services/api.js';
import { formatDateTime } from '../../utils/format.js';

/*
 * /admin/assistant — ask about the shop's data, or ask for a change, in English or Roman Urdu. The server writes every
 * answer. A change is only prepared; it is carried out when its "Confirm Action" button is pressed, never by a message, the
 * Enter key in the question box, or loading the page. ?chat=<id> is the open conversation, so it survives a refresh.
 */
const NEW = 'new';
const isRunning = (data) => data?.messages.some((m) => m.blocks.some((b) => b.confirmation?.status === 'executing'));

function History({ sessions, openId, onOpen }) {
  if (sessions.isPending) return <p className="assist-history__empty">Loading…</p>;
  if (sessions.isError && !sessions.data) {
    return (
      <div className="assist-history__empty">
        <p>{getErrorMessage(sessions.error, 'Could not load your conversations.')}</p>
        <button type="button" className="filters__reset" onClick={() => sessions.refetch()}>
          Try again
        </button>
      </div>
    );
  }
  if (!sessions.data.length) return <p className="assist-history__empty">Your conversations will be listed here. Only you can see them.</p>;
  return (
    <ul className="assist-history__list">
      {sessions.data.map((s) => (
        <li key={s.id}>
          <button type="button" className={s.id === openId ? 'is-active' : ''} aria-current={s.id === openId ? 'true' : undefined} onClick={() => onOpen(s.id)}>
            <span>{s.title}</span>
            <small>{formatDateTime(s.lastMessageAt)}</small>
          </button>
        </li>
      ))}
    </ul>
  );
}

function AdminAssistant() {
  const [params, setParams] = useUrlSearchParams();
  const chat = params.get('chat') || '';
  const [draft, setDraft] = useState('');
  const [historyOpen, setHistoryOpen] = useState(false);
  const [asking, setAsking] = useState(null); // { chat, message }: the question being answered, and where it was asked
  const [problem, setProblem] = useState(null); // { chat, text }
  const input = useRef(null);
  const scroller = useRef(null);
  const openChat = useRef(chat); // what is on screen now, for an answer that arrives later
  useEffect(() => {
    openChat.current = chat;
  }, [chat]);

  const info = useQuery({ queryKey: ['admin', 'assistant', 'info'], queryFn: getAssistantInfo, staleTime: 5 * 60 * 1000 });
  const sessions = useQuery({ queryKey: ['admin', 'assistant', 'sessions'], queryFn: getAssistantSessions });
  const session = useQuery({ queryKey: ['admin', 'assistant', 'session', chat], queryFn: () => getAssistantSession(chat), enabled: Boolean(chat), refetchInterval: (q) => (isRunning(q.state.data) ? 3000 : false) });
  const ask = useAskAssistantMutation();
  const button = useAssistantButtonMutation();
  const [buttonProblem, setButtonProblem] = useState(null); // { id, text }: the last press whose result did not arrive

  const here = chat || NEW;
  const messages = (chat && session.data?.messages) || [];
  const notFound = [400, 404].includes(session.error?.response?.status);
  const waiting = asking?.chat === here ? asking.message : '';
  const error = problem?.chat === here ? problem.text : '';
  const maxLength = info.data?.maxLength || 500;
  const empty = !chat && !waiting;
  const ready = !ask.isPending && (!chat || Boolean(session.data)); // a follow-up needs its conversation

  // A new question or answer comes into view; the start of a long answer stays visible
  const count = messages.length;
  useEffect(() => {
    if (!count && !waiting) return;
    const box = scroller.current;
    const last = box?.querySelector('.assist-messages')?.lastElementChild;
    // Only the conversation scrolls, never the page around it
    if (last) box.scrollTop += waiting ? last.getBoundingClientRect().bottom - box.getBoundingClientRect().bottom + 24 : last.getBoundingClientRect().top - box.getBoundingClientRect().top - 12;
  }, [count, waiting]);

  const open = (id) => {
    setHistoryOpen(false);
    setProblem(null);
    setParams(id ? { chat: id } : {});
    if (!id) input.current?.focus();
  };

  const send = (text) => {
    const message = text.trim();
    if (!message || !ready || message.length > maxLength) return;
    setProblem(null);
    setAsking({ chat: here, message });
    setDraft('');
    ask.mutate(
      { message, sessionId: chat || undefined },
      {
        onSuccess: (data) => {
          // Only follow a new conversation when the admin has not opened another one meanwhile
          if (here === NEW && !openChat.current) setParams({ chat: data.session.id }, { replace: true });
        },
        onError: (err) => {
          setProblem({ chat: here, text: getErrorMessage(err, 'The question could not be answered. Please try again.') });
          if ((openChat.current || NEW) === here) setDraft((now) => now || message); // nothing typed is lost
        },
        onSettled: () => {
          setAsking(null);
          input.current?.focus({ preventScroll: true });
        },
      }
    );
  };

  const actions = {
    running: button.isPending ? button.variables : null,
    problem: buttonProblem,
    press: (operation, id) => {
      setButtonProblem(null);
      button.mutate(
        { operation, id, sessionId: chat },
        { onError: (err) => setButtonProblem({ id, text: `${getErrorMessage(err, 'The server could not finish this request.')} The state shown here is the one saved on the server; nothing is carried out twice.` }) }
      );
    },
  };

  const onSubmit = (e) => {
    e.preventDefault();
    send(draft);
  };
  const onKeyDown = (e) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      send(draft);
    }
  };

  return (
    <div className="assist-page">
      <div className="admin-page-head assist-head">
        <div>
          <p className="admin-page-head__eyebrow">Ask your shop</p>
          <h1 className="admin-page-head__title">Assistant</h1>
          <p className="admin-page-head__lead">Orders, stock, sales and customers, looked up live. It can also prepare a change, which only happens when you confirm it.</p>
        </div>
        <div className="assist-head__actions">
          <button type="button" className="btn btn--ghost btn--sm assist-head__history" aria-expanded={historyOpen} aria-controls="assist-history" onClick={() => setHistoryOpen((v) => !v)}>
            <Icon name="history" size={16} />
            History
          </button>
          <button type="button" className="btn btn--primary btn--sm" onClick={() => open('')}>
            <Icon name="plus" size={16} />
            New conversation
          </button>
        </div>
      </div>

      <div className="assist-layout">
        <aside id="assist-history" className={`assist-history ${historyOpen ? 'is-open' : ''}`} aria-label="Your conversations">
          <h2>Your conversations</h2>
          <History sessions={sessions} openId={chat} onOpen={open} />
        </aside>

        <section className="assist-chat" aria-label="Conversation">
          <div className="assist-scroll" ref={scroller}>
            {empty && (
              <div className="assist-empty">
                <h2>What would you like to know?</h2>
                <p>Ask in English or Roman Urdu, or start with one of these. To change something, write it with the order number, for example “mark order STL-… as Confirmed”.</p>
                <div className="assist-suggestions">
                  {(info.data?.suggestions || []).map((s) => (
                    <button key={s} type="button" onClick={() => send(s)} disabled={!ready}>
                      {s}
                    </button>
                  ))}
                </div>
                {info.isError && <p className="assist-note">{getErrorMessage(info.error, 'The suggestions could not be loaded.')}</p>}
                {info.data && !info.data.aiConfigured && <p className="assist-note">AI is not set up on this server, so only common questions are understood.</p>}
              </div>
            )}
            {chat && session.isPending && (
              <div className="list-loading" role="status">
                <span className="admin-spinner" />
                <p>Loading the conversation…</p>
              </div>
            )}
            {chat && session.isError && !session.data && (
              <div className="empty-state">
                <p className="form-alert">{getErrorMessage(session.error, 'Could not load this conversation.')}</p>
                <button type="button" className="btn btn--ghost btn--sm" onClick={() => (notFound ? open('') : session.refetch())}>
                  {notFound ? 'Start a new conversation' : 'Try again'}
                </button>
              </div>
            )}
            <ol className="assist-messages" aria-live="polite" aria-busy={Boolean(waiting)}>
              {messages.map((m, i) => (
                <AssistantMessage key={m.id} message={m} actions={actions} onPick={i === messages.length - 1 && ready ? send : undefined} />
              ))}
              {waiting && <AssistantMessage key="asking" message={{ role: 'user', text: waiting }} />}
              {waiting && (
                <li key="waiting" className="assist-msg assist-msg--ai assist-msg--waiting">
                  <p className="assist-msg__who">Assistant</p>
                  <p className="assist-msg__text">
                    Looking it up
                    <span className="assist-dots" aria-hidden="true">
                      <i />
                      <i />
                      <i />
                    </span>
                  </p>
                </li>
              )}
            </ol>
          </div>

          {error && (
            <p className="form-alert assist-error" role="alert">
              {error}
            </p>
          )}
          <form className="assist-composer" onSubmit={onSubmit}>
            <label htmlFor="assist-input" className="assist-composer__label">
              Your question or request
            </label>
            <textarea id="assist-input" ref={input} rows={2} value={draft} maxLength={maxLength} placeholder="Kitne orders pending hain?" onChange={(e) => setDraft(e.target.value)} onKeyDown={onKeyDown} />
            <button type="submit" className="btn btn--primary btn--sm" disabled={!draft.trim() || !ready}>
              <Icon name="send" size={16} />
              Send
            </button>
            {draft.length > maxLength - 100 && (
              <small className="assist-composer__count">
                {draft.length} / {maxLength}
              </small>
            )}
          </form>
        </section>
      </div>
    </div>
  );
}

export default AdminAssistant;
