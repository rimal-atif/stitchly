import { imageUrl } from '../../services/api.js';

// Reorder cards in the Boutique Assistant (Milestone 4): purchase history, one piece, a whole order, a pick list.
// Prices, availability and options come from the server (live catalogue); buttons only send a card version, an index
// the server showed, or the chosen size / colour / quantity. Nothing is added until the server confirms it.

const rs = (n) => `Rs ${Number(n || 0).toLocaleString('en-PK')}`;
const fmtDate = (d) => (d ? new Date(d).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }) : '');
const STATUS = {
  available: ['Available', 'ok'],
  short: ['Limited stock', 'warn'],
  out_of_stock: ['Out of stock', 'stop'],
  variant: ['Option unavailable', 'stop'],
  unavailable: ['No longer available', 'stop'],
};

function Badge({ status }) {
  const [label, tone] = STATUS[status] || [status, 'warn'];
  return <span className={`assistant-reorder__badge assistant-reorder__badge--${tone}`}>{label}</span>;
}

function Thumb({ src }) {
  return src ? <img src={imageUrl(src)} alt="" loading="lazy" /> : <span className="assistant-reorder__noimg" />;
}

const variant = (l) => [l.size && `Size ${l.size}`, l.color].filter(Boolean).join(' · ');

function Line({ l, children }) {
  return (
    <li className="assistant-reorder__line">
      <Thumb src={l.image} />
      <span className="assistant-reorder__info">
        <strong>{l.name}</strong>
        <small>
          {[variant(l), `Qty ${l.quantity}`].filter(Boolean).join(' · ')}
          {l.status === 'short' && l.canAdd ? ` · only ${l.canAdd} available` : ''}
        </small>
        <small>
          {l.currentPrice !== undefined ? (
            <>
              Now {rs(l.currentPrice)}
              {l.currentPrice !== l.originalPrice ? <em> (paid {rs(l.originalPrice)})</em> : null}
            </>
          ) : (
            <>Paid {rs(l.originalPrice)}</>
          )}
        </small>
      </span>
      <span className="assistant-reorder__side">
        <Badge status={l.status} />
        {children}
      </span>
    </li>
  );
}

export default function AssistantReorder({ card, active, busy, act }) {
  const disabled = !active || busy;
  const v = card.version;

  if (card.step === 'history') {
    return (
      <div className="assistant-reorder">
        {card.orders.map((o, i) => (
          <div key={o.orderNumber} className="assistant-reorder__order">
            <div className="assistant-reorder__head">
              <span>
                <strong>{o.orderNumber}</strong> · {fmtDate(o.placedAt)}
              </span>
              <button type="button" disabled={busy || !active} onClick={() => act('reorder_order', `${card.list}:${i}`, `Reorder ${o.orderNumber}`)}>
                Reorder all
              </button>
            </div>
            <ul className="assistant-reorder__lines">
              {o.lines.map((l) => (
                <Line key={l.index} l={l}>
                  <button type="button" className="assistant-reorder__mini" disabled={busy || !active} onClick={() => act('reorder_item', `${card.list}:${i}:${l.index}`, `Reorder ${l.name}`)}>
                    {l.status === 'available' || l.status === 'short' ? 'Reorder' : 'Options'}
                  </button>
                </Line>
              ))}
            </ul>
          </div>
        ))}
      </div>
    );
  }

  if (card.step === 'bulk') {
    const available = card.lines.filter((l) => l.status === 'available');
    const other = card.lines.filter((l) => l.status !== 'available');
    return (
      <div className="assistant-reorder" aria-live="polite">
        <p className="assistant-reorder__title">
          Reorder {card.orderNumber} <span>· {fmtDate(card.placedAt)}</span>
        </p>
        {available.length > 0 && (
          <ul className="assistant-reorder__lines">
            {available.map((l) => (
              <Line key={l.index} l={l} />
            ))}
          </ul>
        )}
        {other.length > 0 && (
          <>
            <p className="assistant-reorder__sub">Can&apos;t be added as before</p>
            <ul className="assistant-reorder__lines assistant-reorder__lines--muted">
              {other.map((l) => (
                <Line key={l.index} l={l} />
              ))}
            </ul>
          </>
        )}
        {card.addableCount > 0 && (
          <p className="assistant-reorder__total">
            Estimated total (today&apos;s prices, before delivery): <strong>{rs(card.estimate)}</strong>
          </p>
        )}
        {active && card.addableCount > 0 ? (
          <div className="assistant-reorder__actions">
            <button type="button" className="assistant-reorder__primary" disabled={disabled} onClick={() => act('reorder_confirm', v, 'Yes, add the available pieces')}>
              {busy ? 'Adding…' : `Add ${card.addableCount} to cart`}
            </button>
            {card.hasShort && (
              <button type="button" disabled={disabled} onClick={() => act('reorder_use_available', v, 'Use the available quantity')}>
                Use available quantity
              </button>
            )}
            <button type="button" className="assistant-reorder__ghost" disabled={disabled} onClick={() => act('reorder_cancel', v, 'Not now')}>
              Not now
            </button>
          </div>
        ) : (
          card.addableCount > 0 && <p className="assistant-reorder__closed">This summary is closed.</p>
        )}
      </div>
    );
  }

  if (card.step === 'item') {
    const ok = card.status === 'available';
    return (
      <div className="assistant-reorder" aria-live="polite">
        <div className="assistant-reorder__item">
          <Thumb src={card.product?.image} />
          <div className="assistant-reorder__info">
            <strong>{card.product?.name}</strong>
            <small>
              Bought in {card.orderNumber}
              {card.historical ? ` · ${[card.historical.size && `Size ${card.historical.size}`, card.historical.color, `Qty ${card.historical.quantity}`].filter(Boolean).join(' · ')}` : ''}
            </small>
            <small>
              Now <strong>{rs(card.currentPrice)}</strong>
              {card.currentPrice !== card.originalPrice ? <em> (you paid {rs(card.originalPrice)})</em> : null}
            </small>
            <Badge status={card.status} />
          </div>
        </div>
        {active && (
          <div className="assistant-reorder__options">
            {card.sizes?.length > 1 && (
              <div role="group" aria-label="Size">
                <span>Size</span>
                {card.sizes.map((s) => (
                  <button key={s} type="button" aria-pressed={s === card.size} className={s === card.size ? 'is-on' : ''} disabled={disabled || s === card.size} onClick={() => act('reorder_set', `size:${s}`, `Size ${s}`)}>
                    {s}
                  </button>
                ))}
              </div>
            )}
            {card.colors?.length > 1 && (
              <div role="group" aria-label="Colour">
                <span>Colour</span>
                {card.colors.map((c) => (
                  <button key={c} type="button" aria-pressed={c === card.color} className={c === card.color ? 'is-on' : ''} disabled={disabled || c === card.color} onClick={() => act('reorder_set', `color:${c}`, c)}>
                    {c}
                  </button>
                ))}
              </div>
            )}
            <div role="group" aria-label="Quantity">
              <span>Qty</span>
              <button type="button" disabled={disabled || card.quantity <= 1} onClick={() => act('reorder_set', `qty:${card.quantity - 1}`, `Quantity ${card.quantity - 1}`)} aria-label="Decrease quantity">
                −
              </button>
              <b>{card.quantity}</b>
              <button type="button" disabled={disabled || card.quantity >= 10} onClick={() => act('reorder_set', `qty:${card.quantity + 1}`, `Quantity ${card.quantity + 1}`)} aria-label="Increase quantity">
                +
              </button>
            </div>
          </div>
        )}
        {active ? (
          <div className="assistant-reorder__actions">
            {ok && (
              <button type="button" className="assistant-reorder__primary" disabled={disabled} onClick={() => act('reorder_confirm', v, 'Yes, add it to my cart')}>
                {busy ? 'Adding…' : `Add to cart · ${rs(card.currentPrice * card.quantity)}`}
              </button>
            )}
            {card.status === 'short' && (
              <button type="button" className="assistant-reorder__primary" disabled={disabled} onClick={() => act('reorder_use_available', v, `Use ${card.canAdd} instead`)}>
                Use {card.canAdd} instead
              </button>
            )}
            <button type="button" disabled={disabled} onClick={() => act('reorder_alternatives', v, 'Show similar options')}>
              Similar options
            </button>
            <button type="button" className="assistant-reorder__ghost" disabled={disabled} onClick={() => act('reorder_cancel', v, 'Not now')}>
              Not now
            </button>
          </div>
        ) : (
          <p className="assistant-reorder__closed">This request is closed.</p>
        )}
      </div>
    );
  }

  if (card.step === 'pick' && active) {
    return (
      <div className="assistant-reorder__picks">
        {card.options.map((o) => (
          <button key={o.index} type="button" disabled={disabled} onClick={() => act('reorder_pick', o.index, o.label)}>
            <Thumb src={o.image} />
            <span>
              {o.label}
              <small>
                {o.orderNumber} · {fmtDate(o.placedAt)}
              </small>
            </span>
          </button>
        ))}
      </div>
    );
  }
  return null;
}
