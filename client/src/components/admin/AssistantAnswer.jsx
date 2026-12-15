import { Link } from '@tanstack/react-router';
import AssistantAction from './AssistantAction.jsx';

/*
 * One message of the Admin Assistant. The server sends finished text and cards; this only draws them. Everything is
 * plain text (React escapes it), so a product name or a review can never add markup or a link to the page.
 */
const isAdminPath = (to) => typeof to === 'string' && to.startsWith('/admin/');

function Figures({ block }) {
  return (
    <section className="assist-card">
      <h3 className="assist-card__title">{block.title}</h3>
      <dl className="assist-figures">
        {block.items.map((f) => (
          <div key={f.label}>
            <dt>{f.label}</dt>
            <dd>
              {f.value}
              {f.note && <small>{f.note}</small>}
            </dd>
          </div>
        ))}
      </dl>
    </section>
  );
}

function Row({ item, onPick }) {
  const content = (
    <>
      <span className="assist-row__main">
        <strong>{item.title}</strong>
        {item.detail && <span>{item.detail}</span>}
      </span>
      {(item.value || item.badge) && (
        <span className="assist-row__side">
          {item.value && <span className="assist-row__value">{item.value}</span>}
          {item.badge && <span className={`assist-badge assist-badge--${item.tone || 'off'}`}>{item.badge}</span>}
        </span>
      )}
    </>
  );
  return (
    <li className={onPick ? 'assist-choice' : undefined}>
      {isAdminPath(item.link?.to) ? (
        <Link to={item.link.to} className="assist-row assist-row--link">
          {content}
        </Link>
      ) : (
        <div className="assist-row">{content}</div>
      )}
      {onPick && (
        <button type="button" className="btn btn--ghost btn--sm" aria-label={`Choose ${item.title}`} onClick={onPick}>
          Choose
        </button>
      )}
    </li>
  );
}

function List({ block, onPick }) {
  return (
    <section className="assist-card">
      <h3 className="assist-card__title">{block.title}</h3>
      <ul className="assist-list">
        {block.items.map((item, i) => (
          <Row key={`${item.title}-${i}`} item={item} onPick={item.pick && onPick ? () => onPick(item.pick) : undefined} />
        ))}
      </ul>
      {isAdminPath(block.more?.to) && (
        <Link to={block.more.to} search={block.more.search || {}} className="assist-card__more">
          Open the full page
        </Link>
      )}
    </section>
  );
}

/** onPick(text): only for the newest message, where a choice still answers the question that was asked. */
export function AssistantMessage({ message, actions, onPick }) {
  if (message.role === 'user') {
    return (
      <li className="assist-msg assist-msg--user">
        <p className="assist-msg__who">You</p>
        <p className="assist-msg__text">{message.text}</p>
      </li>
    );
  }
  return (
    <li className="assist-msg assist-msg--ai">
      <p className="assist-msg__who">Assistant</p>
      <p className="assist-msg__text">{message.text}</p>
      {message.blocks.map((b, i) => {
        const key = `${b.type}-${i}`;
        if (b.type === 'figures') return <Figures key={key} block={b} />;
        if (b.type === 'list') return <List key={key} block={b} onPick={onPick} />;
        if (b.type === 'action') return <AssistantAction key={b.confirmationId} block={b} actions={actions} />;
        return b.type === 'note' ? (
          <p key={key} className="assist-note">
            {b.text}
          </p>
        ) : null;
      })}
      {message.notice === 'ai_unavailable' && <p className="assist-note">Answered without AI: it is not available right now, so only common questions are understood.</p>}
    </li>
  );
}

export default AssistantMessage;
