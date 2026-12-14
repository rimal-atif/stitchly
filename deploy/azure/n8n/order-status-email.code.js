// n8n Code node "Build email" of workflow "Stitchly - Email: Order status update" (id Hi6U4tf8zwi6gFOQ).
// Deployed verbatim into the node's jsCode (see server/docs/MILESTONE5-ADMIN-SMART-AUTOMATION.md, section 12).
// Runs inside n8n: $input is n8n's; top-level return is the node's output. Tested by
// server/tests/api/phaseK-order-email-routing.test.mjs.
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const money = (n, cur) => (cur || 'PKR') + ' ' + Number(n || 0).toLocaleString('en-US');
const when = (iso) => { const d = new Date(iso); return isNaN(d) ? '' : d.toLocaleString('en-GB', { timeZone: 'Asia/Karachi', day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }); };
const firstName = (n) => String(n || '').trim().split(/\s+/)[0] || 'there';
const safeUrl = (u) => /^https?:\/\//i.test(String(u || '')) ? String(u) : '';
const button = (url, label) => safeUrl(url) ? '<p style="margin:24px 0"><a href="' + esc(safeUrl(url)) + '" style="background:#6b422f;color:#fffdf9;text-decoration:none;padding:12px 22px;border-radius:6px;display:inline-block;font-weight:bold">' + esc(label) + '</a></p>' : '';
const row = (k, v) => '<tr><td style="padding:6px 12px 6px 0;color:#6a574a">' + esc(k) + '</td><td style="padding:6px 0;font-weight:bold">' + esc(v) + '</td></tr>';
const layout = (title, inner, footer) => '<!doctype html><html><body style="margin:0;background:#f8f4ee;font-family:Arial,Helvetica,sans-serif;color:#33251f"><div style="max-width:600px;margin:0 auto;padding:24px"><div style="font-family:Georgia,serif;font-size:26px;color:#3e2723;padding:8px 0 16px">Stitchly</div><div style="background:#fffdf9;border:1px solid #eadfd3;border-radius:10px;padding:28px"><h1 style="font-family:Georgia,serif;font-size:22px;color:#3e2723;margin:0 0 16px">' + esc(title) + '</h1>' + inner + '</div><p style="font-size:12px;color:#6a574a;padding:12px 4px">' + (footer || 'You are receiving this email because of activity on your Stitchly account. This is a service message, not marketing.') + '</p></div></body></html>';
const itemsTable = (o) => '<table style="width:100%;border-collapse:collapse;margin:12px 0">' + (o.items || []).map(i => '<tr style="border-bottom:1px solid #eadfd3"><td style="padding:8px 0">' + esc(i.name) + '<div style="font-size:12px;color:#6a574a">' + esc([i.size && 'Size ' + i.size, i.color].filter(Boolean).join(' · ')) + ' × ' + esc(i.quantity) + '</div></td><td style="padding:8px 0;text-align:right;white-space:nowrap">' + esc(money(i.lineTotal, o.currency)) + '</td></tr>').join('') + '</table>';
const ev = $input.first().json.event; const d = ev.data || {}; const c = d.customer || {}; const o = d.order || {}; const L = d.links || {};
const out = (m) => [{ json: { eventId: ev.id, reportDelivery: true, tags: [ev.type], ...m } }];
if (ev.type !== 'order.status_changed') throw new Error('Wrong event type ' + ev.type);
const ch = d.change || {}; const sh = d.shipping || null;
// Milestone 5 follow-up: an order confirmed automatically right after checkout gets ONE e-mail that also
// acknowledges the order (its separate "order received" e-mail is never sent - Stitchly marks it superseded).
// Selected only by the verified event data (data.notification.template), never guessed.
if (d.notification && d.notification.template === 'order_received_and_confirmed' && ch.to === 'Confirmed') {
  const cod = String(o.paymentMethod || '').toLowerCase() === 'cash on delivery';
  const place = [o.deliveryCity, o.deliveryProvince].filter(Boolean).join(', ');
  const steps = '<h2 style="font-family:Georgia,serif;font-size:17px;color:#3e2723;margin:24px 0 8px">What happens next</h2><ol style="margin:0 0 8px;padding-left:20px;line-height:1.6">'
    + '<li>Our team prepares and carefully packs your order.</li>'
    + '<li>We e-mail you when it ships' + (place ? ' to ' + esc(place) : '') + ', with the courier and tracking number.</li>'
    + (cod ? '<li>Please keep ' + esc(money(o.totalAmount, o.currency)) + ' ready - you pay in cash when your order arrives.</li>' : '<li>You will receive your order at the address you gave at checkout.</li>')
    + '</ol>';
  return out({ kind: 'customer', to: c.email, toName: c.name, tags: [ev.type, 'order.received_and_confirmed'],
    subject: 'Your Stitchly Order is Confirmed - ' + o.orderNumber,
    html: layout('Your order is confirmed', '<p>Hi ' + esc(firstName(c.name)) + ',</p><p>Thank you for shopping with Stitchly! We have received your order <strong>' + esc(o.orderNumber) + '</strong>' + (o.placedAt ? ' placed on ' + esc(when(o.placedAt)) : '') + ', and it is now <strong>confirmed</strong>.</p>'
      + itemsTable(o)
      + '<table style="width:100%">' + row('Order', o.orderNumber) + row('Status', 'Confirmed') + row('Subtotal', money(o.subtotal, o.currency)) + row('Delivery', money(o.deliveryCharges, o.currency)) + row('Total', money(o.totalAmount, o.currency)) + row('Payment', cod ? 'Cash on Delivery (pay when it arrives)' : (o.paymentMethod || '')) + (place ? row('Delivering to', place) : '') + '</table>'
      + steps + button(L.customerOrderUrl, 'View your order')) });
}
const lines = { Confirmed: 'Good news - your order has been confirmed and will be prepared soon.', Preparing: 'Your order is being prepared.', Shipped: 'Your order is on its way!', Delivered: 'Your order has been delivered. We hope you love it!', Pending: 'Your order is pending.' };
return out({ kind: 'customer', to: c.email, toName: c.name, subject: 'Order ' + o.orderNumber + ': ' + ch.to,
  html: layout('Your order is ' + String(ch.to || '').toLowerCase(), '<p>Hi ' + esc(firstName(c.name)) + ',</p><p>' + esc(lines[ch.to] || ('Your order status is now ' + ch.to + '.')) + '</p><table style="width:100%">' + row('Order', o.orderNumber) + row('Status', (ch.from ? ch.from + ' → ' : '') + ch.to) + (ch.changedAt ? row('Updated', when(ch.changedAt)) : '') + (sh && sh.courier ? row('Courier', sh.courier) : '') + (sh && sh.trackingNumber ? row('Tracking number', sh.trackingNumber) : '') + '</table>' + button(L.customerOrderUrl, 'View your order')) });