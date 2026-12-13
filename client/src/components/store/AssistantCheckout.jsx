import { Link } from '@tanstack/react-router';
import { imageUrl } from '../../services/api.js';
import { SITE } from '../../config/site.js';

/*
 * The ordering steps the Boutique Assistant shows inside the chat (conversational checkout).
 *
 * Everything shown here — product, price, delivery charges, total, delivery details — was worked out by the
 * server from MongoDB. A button only sends the customer's choice ("size M", "confirm summary 3"); the server
 * checks it again, so an old or tampered button can never order something the customer did not see.
 * Buttons are live only on the newest question; older cards stay as a read-only record of the conversation.
 */

const rs = (n) => `Rs ${Math.round(Number(n) || 0).toLocaleString('en-PK')}`;

function Thumb({ product }) {
  const cover = product?.images?.[0];
  return (
    <span className="assistant-checkout__thumb">
      {cover ? <img src={imageUrl(cover)} alt="" loading="lazy" /> : <span aria-hidden="true">{SITE.name.charAt(0)}</span>}
    </span>
  );
}

function Choices({ options, label, active, busy, onPick, format = (o) => o }) {
  return (
    <div className="assistant-checkout__choices" role="group" aria-label={label}>
      {options.map((o) => (
        <button key={o} type="button" className="assistant-checkout__choice" disabled={!active || busy} onClick={() => onPick(o)}>
          {format(o)}
        </button>
      ))}
    </div>
  );
}

function Delivery({ delivery }) {
  if (!delivery) return null;
  return (
    <address className="assistant-checkout__address">
      <strong>{delivery.fullName}</strong>
      <span>{delivery.phone}</span>
      <span>{[delivery.street, delivery.city, delivery.province, delivery.postalCode].filter(Boolean).join(', ')}</span>
    </address>
  );
}

function Summary({ step, active, busy, act }) {
  const p = step.product || {};
  return (
    <div className="assistant-checkout__summary">
      <div className="assistant-checkout__item">
        <Thumb product={p} />
        <div>
          <p className="assistant-checkout__name">{p.name}</p>
          <p className="assistant-checkout__meta">
            {[step.size && `Size ${step.size}`, step.color, `Qty ${step.quantity}`].filter(Boolean).join(' · ')}
          </p>
          <p className="assistant-checkout__meta">{rs(step.unitPrice)} each</p>
        </div>
      </div>
      <dl className="assistant-checkout__totals">
        <div>
          <dt>Subtotal</dt>
          <dd>{rs(step.subtotal)}</dd>
        </div>
        <div>
          <dt>Delivery</dt>
          <dd>{step.deliveryFee ? rs(step.deliveryFee) : 'Free'}</dd>
        </div>
        <div className="assistant-checkout__total">
          <dt>Total</dt>
          <dd>{rs(step.total)}</dd>
        </div>
        <div>
          <dt>Payment</dt>
          <dd>{step.paymentMethod}</dd>
        </div>
      </dl>
      <p className="assistant-checkout__label">Deliver to</p>
      <Delivery delivery={step.delivery} />
      {active ? (
        <>
          <button type="button" className="assistant-checkout__confirm" disabled={busy} onClick={() => act('confirm', step.version, 'Yes, confirm my order')}>
            {busy ? 'Placing your order…' : `Confirm order · ${rs(step.total)}`}
          </button>
          <div className="assistant-checkout__edit">
            {step.canChangeSize && (
              <button type="button" disabled={busy} onClick={() => act('change', 'size', 'I want to change my size')}>
                Change size
              </button>
            )}
            {step.canChangeColor && (
              <button type="button" disabled={busy} onClick={() => act('change', 'color', 'I want to change the colour')}>
                Change colour
              </button>
            )}
            <button type="button" disabled={busy} onClick={() => act('change', 'quantity', 'I want to change the quantity')}>
              Change quantity
            </button>
            <button type="button" disabled={busy} onClick={() => act('change', 'address', 'I want to change the delivery address')}>
              Change address
            </button>
            <button type="button" className="assistant-checkout__cancel" disabled={busy} onClick={() => act('cancel', '', 'No, cancel it')}>
              Cancel
            </button>
          </div>
        </>
      ) : (
        <p className="assistant-checkout__stale">This summary is no longer current.</p>
      )}
    </div>
  );
}

/**
 * @param step     the message's checkout block from the server
 * @param active   true when this is the newest ordering question and it is still open
 * @param busy     a message is being sent
 * @param act      (type, value, label) → sends the choice as a chat message
 */
function AssistantCheckout({ step, active, busy, act, loggedIn, onNavigate }) {
  if (!step?.step) return null;
  const product = step.product;

  if (step.step === 'placed') {
    return (
      <div className="assistant-checkout assistant-checkout--placed" role="status">
        <p className="assistant-checkout__eyebrow">Order placed</p>
        <p className="assistant-checkout__number">{step.orderNumber}</p>
        {step.total != null && <p className="assistant-checkout__meta">Total {rs(step.total)} · Cash on Delivery</p>}
        <Link to="/my-orders" className="assistant-order__link" onClick={onNavigate}>
          View in My Orders
        </Link>
      </div>
    );
  }
  if (step.step === 'summary') {
    return (
      <div className="assistant-checkout">
        <Summary step={step} active={active} busy={busy} act={act} />
      </div>
    );
  }
  if (!['size', 'color', 'quantity', 'use_saved', 'login', 'field'].includes(step.step)) return null;

  return (
    <div className="assistant-checkout">
      {product && (
        <div className="assistant-checkout__item assistant-checkout__item--small">
          <Thumb product={product} />
          <div>
            <p className="assistant-checkout__name">{product.name}</p>
            <p className="assistant-checkout__meta">{rs(product.price)}</p>
          </div>
        </div>
      )}
      {step.step === 'size' && (
        <Choices options={step.options || []} label="Choose a size" active={active} busy={busy} onPick={(o) => act('size', o, `Size ${o}`)} />
      )}
      {step.step === 'color' && (
        <Choices options={step.options || []} label="Choose a colour" active={active} busy={busy} onPick={(o) => act('color', o, o)} />
      )}
      {step.step === 'quantity' && (
        <Choices
          options={step.options || []}
          label="Choose a quantity"
          active={active}
          busy={busy}
          onPick={(o) => act('quantity', o, `Quantity ${o}`)}
          format={(o) => `${o}`}
        />
      )}
      {step.step === 'use_saved' && (
        <>
          <Delivery delivery={step.delivery} />
          {active && (
            <div className="assistant-checkout__choices">
              <button type="button" className="assistant-checkout__choice assistant-checkout__choice--main" disabled={busy} onClick={() => act('use_saved', 'yes', 'Yes, use my saved address')}>
                Use these details
              </button>
              <button type="button" className="assistant-checkout__choice" disabled={busy} onClick={() => act('use_saved', 'no', 'Use a different address')}>
                Different address
              </button>
            </div>
          )}
        </>
      )}
      {step.step === 'login' && active && (
        loggedIn ? (
          <button type="button" className="assistant-checkout__confirm" disabled={busy} onClick={() => act('continue', '', 'Continue my order')}>
            Continue my order
          </button>
        ) : (
          <Link to="/login" className="assistant-msg__login" onClick={onNavigate} data-carry-chat="true">
            Log in to continue
          </Link>
        )
      )}
      {step.step === 'field' && active && <p className="assistant-checkout__hint">Type your answer below — it is used for this order only.</p>}
      {active && step.step !== 'login' && (
        <button type="button" className="assistant-checkout__textcancel" disabled={busy} onClick={() => act('cancel', '', 'Cancel this order')}>
          Cancel order
        </button>
      )}
    </div>
  );
}

export default AssistantCheckout;
