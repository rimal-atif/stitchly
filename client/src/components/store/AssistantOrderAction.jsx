// Order cancellation / change cards in the Boutique Assistant (Milestone 3).
// The server keeps the pending action (exact order, change, version, expiry); the buttons only send the card's
// version or an index into what the server showed. Nothing is cancelled or changed until the server confirms.

const rs = (n) => `Rs ${Number(n || 0).toLocaleString('en-PK')}`;

const FIELD_LABEL = { address: 'Delivery address', phone: 'Contact number', size: 'Size', color: 'Colour', quantity: 'Quantity', remove_item: 'Remove an item' };

function Before({ type, before, after, itemName }) {
  if (type === 'address') {
    return (
      <>
        <dt>Old address</dt>
        <dd>{[before.street, before.city].filter(Boolean).join(', ')}</dd>
        <dt>New address</dt>
        <dd className="assistant-orderact__new">{[after.street, after.city].join(', ')}</dd>
      </>
    );
  }
  if (type === 'phone') {
    return (
      <>
        <dt>Old number</dt>
        <dd>{before.phone}</dd>
        <dt>New number</dt>
        <dd className="assistant-orderact__new">{after.phone}</dd>
      </>
    );
  }
  const line = (v) => [v.size && `Size ${v.size}`, v.color, `Qty ${v.quantity}`].filter(Boolean).join(' · ');
  return (
    <>
      <dt>Item</dt>
      <dd>{itemName}</dd>
      <dt>Now</dt>
      <dd>{line(before)}</dd>
      <dt>{type === 'remove_item' ? 'Change' : 'New'}</dt>
      <dd className="assistant-orderact__new">{type === 'remove_item' ? 'Removed from the order' : line(after)}</dd>
    </>
  );
}

export default function AssistantOrderAction({ card, active, busy, act }) {
  const disabled = !active || busy;
  const v = card.version;

  if (card.step === 'cancel_confirm') {
    const o = card.order || {};
    return (
      <div className="assistant-orderact" aria-live="polite">
        <p className="assistant-orderact__title">Cancel order {o.orderNumber}?</p>
        <dl className="assistant-orderact__grid">
          <dt>Status</dt>
          <dd>{o.status}</dd>
          <dt>Items</dt>
          <dd>{(o.lines || []).map((l) => `${l.quantity} × ${l.name}`).join(', ')}</dd>
          <dt>Total</dt>
          <dd>{o.totalText}</dd>
        </dl>
        <p className="assistant-orderact__note">Eligible: the order has not been prepared yet. Stock is released and nothing is charged.</p>
        {active ? (
          <div className="assistant-orderact__actions">
            <button type="button" className="assistant-orderact__danger" disabled={disabled} onClick={() => act('order_confirm', v, 'Yes, cancel order')}>
              {busy ? 'Working…' : 'Yes, cancel order'}
            </button>
            <button type="button" className="assistant-orderact__ghost" disabled={disabled} onClick={() => act('order_cancel_action', v, 'Keep my order')}>
              Keep my order
            </button>
          </div>
        ) : (
          <p className="assistant-orderact__closed">This request is closed.</p>
        )}
      </div>
    );
  }

  if (card.step === 'modify_confirm') {
    const p = card.preview || {};
    return (
      <div className="assistant-orderact" aria-live="polite">
        <p className="assistant-orderact__title">
          Change order {card.orderNumber} — {FIELD_LABEL[p.type] || 'details'}
        </p>
        <dl className="assistant-orderact__grid">
          <Before type={p.type} before={p.before || {}} after={p.after || {}} itemName={p.itemName} />
          {p.difference !== 0 && p.subtotalAfter !== undefined && (
            <>
              <dt>Delivery</dt>
              <dd>
                {rs(p.deliveryBefore)} → {rs(p.deliveryAfter)}
              </dd>
            </>
          )}
          <dt>Total</dt>
          <dd>
            {p.difference ? (
              <>
                {rs(p.totalBefore)} → <strong>{rs(p.totalAfter)}</strong> ({p.difference > 0 ? '+' : '−'}
                {rs(Math.abs(p.difference))})
              </>
            ) : (
              <>{rs(p.totalAfter)} (unchanged)</>
            )}
          </dd>
        </dl>
        {p.difference !== 0 && <p className="assistant-orderact__note">Cash on Delivery: the new total is paid on delivery.</p>}
        {active ? (
          <div className="assistant-orderact__actions">
            <button type="button" className="assistant-orderact__primary" disabled={disabled} onClick={() => act('order_confirm', v, 'Yes, confirm the change')}>
              {busy ? 'Working…' : 'Confirm change'}
            </button>
            <button type="button" className="assistant-orderact__ghost" disabled={disabled} onClick={() => act('order_cancel_action', v, "Don't change my order")}>
              Don&apos;t change
            </button>
          </div>
        ) : (
          <p className="assistant-orderact__closed">This request is closed.</p>
        )}
      </div>
    );
  }

  if (!active) return null; // question cards disappear once answered

  if (card.step === 'pick') {
    return (
      <div className="assistant-orderact__chips">
        {card.options.map((o) => (
          <button key={o.orderNumber} type="button" disabled={disabled} onClick={() => act('order_pick', o.index, o.orderNumber)}>
            {o.orderNumber} · {o.status} · {rs(o.total)}
          </button>
        ))}
      </div>
    );
  }
  if (card.step === 'choose_change') {
    return (
      <div className="assistant-orderact__chips">
        {card.options.map((t) => (
          <button key={t} type="button" disabled={disabled} onClick={() => act('order_change', t, `Change the ${(FIELD_LABEL[t] || t).toLowerCase()}`)}>
            {FIELD_LABEL[t] || t}
          </button>
        ))}
        <button type="button" className="assistant-orderact__ghost" disabled={disabled} onClick={() => act('order_cancel_action', v, 'Never mind')}>
          Never mind
        </button>
      </div>
    );
  }
  if (card.step === 'pick_item') {
    return (
      <div className="assistant-orderact__chips">
        {card.options.map((o) => (
          <button key={o.index} type="button" disabled={disabled} onClick={() => act('order_pick_item', o.index, o.label)}>
            {o.label}
          </button>
        ))}
      </div>
    );
  }
  if ((card.step === 'value' || card.step === 'field') && card.options?.length > 0) {
    return (
      <div className="assistant-orderact__chips">
        {card.options.map((o) => (
          <button key={o} type="button" disabled={disabled} onClick={() => act('order_value', o, o)}>
            {o}
          </button>
        ))}
      </div>
    );
  }
  return null;
}
