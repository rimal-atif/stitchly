import { Link } from '@tanstack/react-router';
import { imageUrl } from '../../services/api.js';
import { SITE } from '../../config/site.js';

/*
 * Cart cards the Boutique Assistant shows in the chat (AI cart management, Milestone 2).
 *
 * The chat works on the customer's REAL cart — the same one as the bag on the website. Every figure here (items,
 * sizes, quantities, unit prices, line totals, delivery, total) comes from the server, which read it from MongoDB.
 * A button only sends the customer's choice ("size M", "+ on line 2 of card 7", "confirm 4"); the server checks it
 * again and refuses a stale one. Only the newest card's buttons are live; older cards stay as a record.
 */

const rs = (n) => `Rs ${Math.round(Number(n) || 0).toLocaleString('en-PK')}`;

function Thumb({ image, name }) {
  return (
    <span className="assistant-checkout__thumb">
      {image ? <img src={imageUrl(image)} alt="" loading="lazy" /> : <span aria-hidden="true">{(name || SITE.name).charAt(0)}</span>}
    </span>
  );
}

function Choices({ options, label, active, busy, onPick }) {
  return (
    <div className="assistant-checkout__choices" role="group" aria-label={label}>
      {options.map((o) => (
        <button key={o} type="button" className="assistant-checkout__choice" disabled={!active || busy} onClick={() => onPick(o)}>
          {o}
        </button>
      ))}
    </div>
  );
}

function ProductLine({ product, extra }) {
  if (!product) return null;
  return (
    <div className="assistant-checkout__item assistant-checkout__item--small">
      <Thumb image={product.images?.[0] || product.image} name={product.name} />
      <div>
        <p className="assistant-checkout__name">{product.name}</p>
        <p className="assistant-checkout__meta">{[product.price != null && rs(product.price), extra].filter(Boolean).join(' · ')}</p>
      </div>
    </div>
  );
}

function CartSummary({ card, active, busy, act, onNavigate }) {
  if (!card.items?.length) {
    return (
      <p className="assistant-cart__empty" role="status">
        Your cart is empty.
      </p>
    );
  }
  return (
    <>
      <ul className="assistant-cart__items" aria-label="Items in your cart">
        {card.items.map((it) => (
          <li key={it.index} className={`assistant-cart__line ${it.highlight ? 'assistant-cart__line--new' : ''} ${it.status !== 'ok' ? 'assistant-cart__line--issue' : ''}`}>
            <Thumb image={it.product.image} name={it.product.name} />
            <div className="assistant-cart__info">
              <p className="assistant-checkout__name">{it.product.name}</p>
              <p className="assistant-checkout__meta">{[it.size && `Size ${it.size}`, it.color].filter(Boolean).join(' · ') || ' '}</p>
              <p className="assistant-checkout__meta">
                {rs(it.unitPrice)} × {it.quantity} = <strong>{rs(it.lineTotal)}</strong>
              </p>
              {it.message && <p className="assistant-cart__issue">{it.message}</p>}
              {active && (
                <div className="assistant-cart__controls">
                  <div className="assistant-cart__qty" role="group" aria-label={`Quantity of ${it.product.name}`}>
                    <button type="button" aria-label="One less" disabled={busy || it.quantity <= 1} onClick={() => act('cart_dec', `${card.snapshot}:${it.index}`, `One less ${it.product.name}`)}>
                      −
                    </button>
                    <span aria-live="polite">{it.quantity}</span>
                    <button type="button" aria-label="One more" disabled={busy || it.quantity >= it.maxQuantity} onClick={() => act('cart_inc', `${card.snapshot}:${it.index}`, `One more ${it.product.name}`)}>
                      +
                    </button>
                  </div>
                  <button type="button" className="assistant-cart__remove" disabled={busy} onClick={() => act('cart_remove', `${card.snapshot}:${it.index}`, `Remove ${it.product.name}`)}>
                    Remove
                  </button>
                </div>
              )}
            </div>
          </li>
        ))}
      </ul>
      <dl className="assistant-checkout__totals">
        <div>
          <dt>Subtotal</dt>
          <dd>{rs(card.subtotal)}</dd>
        </div>
        <div>
          <dt>Delivery</dt>
          <dd>{card.deliveryFee ? rs(card.deliveryFee) : 'Free'}</dd>
        </div>
        <div className="assistant-checkout__total">
          <dt>Total</dt>
          <dd>{rs(card.total)}</dd>
        </div>
      </dl>
      {card.freeAbove > 0 && card.deliveryFee > 0 && <p className="assistant-checkout__hint">Free delivery on orders of {rs(card.freeAbove)} or more.</p>}
      <div className="assistant-cart__links">
        <Link to="/cart" className="assistant-cart__link" onClick={onNavigate}>
          View bag
        </Link>
        <Link to="/checkout" className="assistant-cart__link assistant-cart__link--main" onClick={onNavigate}>
          Go to checkout
        </Link>
      </div>
    </>
  );
}

function Outfit({ card, active, busy, act }) {
  const final = card.step === 'outfit_final';
  return (
    <>
      <p className="assistant-checkout__eyebrow">{final ? 'Your outfit — final check' : `${card.occasion ? `${card.occasion} ` : ''}outfit within ${rs(card.budget)}`}</p>
      <ul className="assistant-cart__items">
        {card.items.map((it) => (
          <li key={it.product._id} className="assistant-cart__line">
            <Thumb image={it.product.images?.[0]} name={it.product.name} />
            <div className="assistant-cart__info">
              <Link to={`/products/${it.product._id}`} className="assistant-checkout__name assistant-cart__plink">
                {it.product.name}
              </Link>
              <p className="assistant-checkout__meta">{[rs(it.price), it.size && `Size ${it.size}`, it.color].filter(Boolean).join(' · ')}</p>
            </div>
          </li>
        ))}
      </ul>
      <dl className="assistant-checkout__totals">
        <div className="assistant-checkout__total">
          <dt>Outfit total</dt>
          <dd>{rs(card.total)}</dd>
        </div>
        <div>
          <dt>Left in budget</dt>
          <dd>{rs(card.remaining)}</dd>
        </div>
      </dl>
      {card.notice && <p className="assistant-checkout__hint">{card.notice}</p>}
      {active && (
        <div className="assistant-checkout__choices">
          <button type="button" className="assistant-checkout__choice assistant-checkout__choice--main" disabled={busy} onClick={() => act('cart_confirm', card.version, final ? 'Yes, add them all to my cart' : 'Add the complete outfit')}>
            {final ? `Add all to cart · ${rs(card.total)}` : 'Add complete outfit'}
          </button>
          <button type="button" className="assistant-checkout__choice" disabled={busy} onClick={() => act('cart_cancel', card.version, 'No thanks')}>
            No thanks
          </button>
        </div>
      )}
    </>
  );
}

/**
 * @param card      the message's cart block from the server
 * @param active    true when this is the newest cart card and its question is still open
 * @param busy      a message is being sent
 * @param act       (type, value, label) → sends the choice as a chat message
 */
function AssistantCart({ card, active, busy, act, loggedIn, onNavigate, onLogin }) {
  if (!card?.step) return null;
  const { step } = card;

  if (step === 'cancelled') return null;
  if (step === 'cart') {
    return (
      <div className="assistant-checkout assistant-cart" aria-label="Your cart">
        <CartSummary card={card} active={active} busy={busy} act={act} onNavigate={onNavigate} />
      </div>
    );
  }
  if (step === 'outfit' || step === 'outfit_final') {
    return (
      <div className="assistant-checkout assistant-cart">
        <Outfit card={card} active={active} busy={busy} act={act} />
      </div>
    );
  }
  if (step === 'checkout_link') {
    return (
      <div className="assistant-checkout assistant-cart">
        <Link to="/checkout" className="assistant-checkout__confirm assistant-cart__go" onClick={onNavigate}>
          Go to checkout · {rs(card.total)}
        </Link>
      </div>
    );
  }
  if (step === 'login') {
    if (loggedIn) {
      return active ? (
        <div className="assistant-checkout assistant-cart">
          <button type="button" className="assistant-checkout__confirm" disabled={busy} onClick={() => act('cart_continue', '', 'Continue')}>
            Continue
          </button>
        </div>
      ) : null;
    }
    return (
      <Link to="/login" className="assistant-msg__login" onClick={onLogin}>
        Log in to use your cart
      </Link>
    );
  }
  if (step === 'confirm_clear') {
    return (
      <div className="assistant-checkout assistant-cart">
        {active ? (
          <div className="assistant-checkout__choices">
            <button type="button" className="assistant-checkout__choice assistant-cart__danger" disabled={busy} onClick={() => act('cart_confirm', card.version, 'Yes, empty my cart')}>
              Yes, remove all {card.count}
            </button>
            <button type="button" className="assistant-checkout__choice assistant-checkout__choice--main" disabled={busy} onClick={() => act('cart_cancel', card.version, 'No, keep my cart')}>
              Keep my cart
            </button>
          </div>
        ) : (
          <p className="assistant-checkout__stale">This question is closed.</p>
        )}
      </div>
    );
  }
  if (step === 'interest') {
    return (
      <div className="assistant-checkout assistant-cart">
        <ProductLine product={card.product} extra={card.size && `Size ${card.size}`} />
        {active && (
          <div className="assistant-checkout__choices">
            <button type="button" className="assistant-checkout__choice assistant-checkout__choice--main" disabled={busy} onClick={() => act('cart_confirm', card.version, 'Yes, add it to my cart')}>
              Add to cart
            </button>
            <button type="button" className="assistant-checkout__choice" disabled={busy} onClick={() => act('cart_cancel', card.version, 'Not now')}>
              Not now
            </button>
          </div>
        )}
      </div>
    );
  }
  if (step === 'pick') {
    return (
      <div className="assistant-checkout assistant-cart">
        <ul className="assistant-cart__items" aria-label="Which item?">
          {card.options.map((o) => (
            <li key={o.index}>
              <button type="button" className="assistant-cart__pick" disabled={!active || busy} onClick={() => act('cart_pick', o.index, o.label)}>
                <Thumb image={o.image} name={o.label} />
                <span>{o.label}</span>
              </button>
            </li>
          ))}
        </ul>
        {active && (
          <button type="button" className="assistant-checkout__textcancel" disabled={busy} onClick={() => act('cart_cancel', '', 'Never mind')}>
            Never mind
          </button>
        )}
      </div>
    );
  }
  if (['size', 'color', 'quantity'].includes(step)) {
    const type = { size: 'cart_size', color: 'cart_color', quantity: 'cart_qty' }[step];
    const label = { size: 'Choose a size', color: 'Choose a colour', quantity: 'Choose a quantity' }[step];
    return (
      <div className="assistant-checkout assistant-cart">
        <ProductLine product={card.product} />
        <Choices options={(card.options || []).map(String)} label={label} active={active} busy={busy} onPick={(o) => act(type, o, step === 'size' ? `Size ${o}` : step === 'quantity' ? `Quantity ${o}` : o)} />
        {active && (
          <button type="button" className="assistant-checkout__textcancel" disabled={busy} onClick={() => act('cart_cancel', '', 'Never mind')}>
            Never mind
          </button>
        )}
      </div>
    );
  }
  return null;
}

export default AssistantCart;
