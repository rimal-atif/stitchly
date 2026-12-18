import { SEVERITIES } from '../../models/SystemAlert.js';

/*
 * Every alert the monitoring can raise: its category and its texts. The texts are fixed here; reports and records only add
 * numbers, dates and order numbers, so nothing from outside can end up in an alert or an e-mail.
 *
 *   confirm  how many checks in a row must see it before it is shown (1 when the record itself already proves it)
 *   holdMs   keeps a momentary event (a restart) visible for this long
 *   records  finished records that stay as they are: closing such an alert is final unless more are added
 */
export const rankOf = (severity) => SEVERITIES.indexOf(severity);

const ORDERS = { to: '/admin/orders', label: 'Orders' };
const ACTIVITY = { to: '/admin/automation?tab=activity', label: 'Activity' };

export const WORKFLOWS = {
  poller: ['Event poller', 'critical'],
  router: ['Process event (router)', 'critical'],
  send_email: ['Send email (Brevo)', 'critical'],
  signed_request: ['Signed API request', 'critical'],
  error_alert: ['Error alert', 'high'],
  welcome: ['Email: Customer welcome', 'high'],
  order_confirmation: ['Email: Order confirmation', 'high'],
  order_status: ['Email: Order status update', 'high'],
  order_cancellation: ['Email: Order cancellation', 'high'],
  shipping: ['Email: Shipping update', 'high'],
  low_stock: ['Admin alert: Low stock', 'high'],
  out_of_stock: ['Admin alert: Out of stock', 'high'],
  recovery_review: ['Admin alert: Recovery review', 'high'],
};

// severity when it is not running, and what stops working
export const CONTAINERS = {
  api: ['critical', 'the shop, the admin pages and all automations'],
  mongo: ['critical', 'the shop and the admin pages (database)'],
  caddy: ['critical', 'the connection between the website and the API'],
  n8n: ['high', 'customer and admin e-mails'],
  'task-runners': ['high', 'the steps inside n8n workflows, and so all e-mails'],
  postgres: ['high', 'the support inbox (Chatwoot database)'],
  redis: ['high', 'the support inbox (Chatwoot queue)'],
  'chatwoot-web': ['high', 'the support inbox'],
  'chatwoot-sidekiq': ['high', 'background work of the support inbox'],
  'caddy-chat': ['high', 'the address of the support inbox'],
  waha: ['high', 'WhatsApp messages'],
  'waha-callback': ['high', 'replies from the support inbox to WhatsApp'],
  'redis-waha': ['high', 'the WhatsApp message queue'],
};

const CHECK_VM = 'On the server, look at /var/log/stitchly/health.log and at "docker compose ps". ';
const infra = (severity, title, what, why, action = `${CHECK_VM}deploy/azure/README.md explains each service.`, extra = {}) => ({ category: 'infrastructure', severity, title: () => title, what: () => what, why: () => why, action: () => action, confirm: 2, ...extra });

export const SIGNALS = {
  // ---------------------------------------------------------------- Admin Assistant
  'assistant.unfinished': {
    category: 'assistant',
    severity: 'high',
    records: true,
    title: () => 'An assistant action never finished',
    what: (d) => `${d.action} for ${d.label} was confirmed, but no result was recorded. The server probably stopped in between.`,
    why: () => 'The change may have been made completely, partly or not at all. It is never repeated automatically.',
    action: () => 'Open the record and compare it with what was requested. Repeat the change only if it was not made, then close this alert.',
    reference: (d) => d.reference || ACTIVITY,
  },
  'assistant.incomplete': {
    category: 'assistant',
    severity: 'high',
    records: true,
    title: () => 'An assistant action was carried out only partly',
    what: (d) => `${d.action} for ${d.label} was made, but a step after it did not complete.${d.open ? ` Still open: ${d.open}.` : ''}`,
    why: () => 'Stock, a notification or the activity log may not match the change.',
    action: (d) => (d.cancel ? 'Open the order. If stock is missing, use "Retry restock". A missing cancellation e-mail is normally created again by itself.' : 'Open the record, check it, and then close this alert.'),
    reference: (d) => d.reference || ACTIVITY,
  },
  'assistant.failed': {
    category: 'assistant',
    severity: 'medium',
    records: true,
    title: () => 'An assistant action failed',
    what: (d) => `${d.action} for ${d.label} was confirmed, but a server error stopped it. Nothing was changed.`,
    why: () => 'The requested change is missing.',
    action: () => 'Try it again, or make the change on its admin page. If it fails again, the API log on the server shows the reason.',
    reference: (d) => d.reference || ACTIVITY,
  },

  // ---------------------------------------------------------------- notifications
  'notifications.stuck': {
    category: 'notifications',
    severity: 'medium',
    title: () => 'Notifications are waiting too long',
    what: (d) => `${d.size} ${d.size === 1 ? 'notification has' : 'notifications have'} been waiting for up to ${d.waited}${d.orders}. They are stored, but not confirmed as sent.`,
    why: () => 'Customers may not have received news about their order yet.',
    action: () => 'Open n8n → Executions and look at the newest runs of "Process event (router)". Nothing is lost: waiting notifications are offered again by themselves.',
    reference: () => ORDERS,
  },
  'notifications.retrying': {
    category: 'notifications',
    severity: 'medium',
    title: () => 'Notifications keep being retried',
    what: (d) => `${d.size} ${d.size === 1 ? 'notification was' : 'notifications were'} offered to n8n ${d.attempts} times or more without being confirmed${d.orders}.`,
    why: () => 'Sending fails repeatedly. After 10 attempts Stitchly gives up.',
    action: () => 'Open n8n → Executions and read the error of the newest failed run. Check in Brevo whether the daily limit has been reached.',
    reference: () => ORDERS,
  },
  'notifications.failed': {
    category: 'notifications',
    severity: 'high',
    records: true,
    title: (d) => `Notifications could not be sent: ${d.typeLabel}`,
    what: (d) => `Stitchly gave up on ${d.size} ${d.size === 1 ? 'notification' : 'notifications'} of ${d.dayLabel}${d.orders}. ${d.size === 1 ? 'It was' : 'They were'} never confirmed as sent.`,
    why: (d) => (d.inventory ? 'You were not told about this stock level by e-mail.' : 'These customers probably did not receive this e-mail.'),
    action: (d) => (d.inventory ? 'Check the product on the Inventory page. Then close this alert.' : 'Contact these customers yourself if it matters, and look at n8n → Executions for the reason. Then close this alert.'),
    reference: (d) => (d.inventory ? { to: '/admin/inventory', label: 'Inventory' } : ORDERS),
  },
  'notifications.email_failed': {
    category: 'notifications',
    severity: 'medium',
    records: true,
    title: (d) => `E-mails were reported as failed: ${d.typeLabel}`,
    what: (d) => `n8n finished its work, but reported ${d.size} ${d.size === 1 ? 'e-mail' : 'e-mails'} of ${d.dayLabel} as failed${d.orders}.`,
    why: () => 'These customers probably did not receive this e-mail.',
    action: () => 'Look in Brevo → Transactional → Logs for the reason, for example a wrong address. Contact the customer another way if needed.',
    reference: () => ORDERS,
  },

  // ---------------------------------------------------------------- n8n
  'n8n.poller': {
    category: 'automation',
    severity: 'high',
    title: () => 'n8n no longer collects notifications',
    what: (d) => `n8n normally asks for new notifications every 2 minutes. The last time was ${d.since} ago.`,
    why: () => 'No order, shipping or welcome e-mail is sent while this lasts. They are stored and sent later.',
    action: () => 'Open n8n and check that "Event poller (schedule)" is active and its newest runs succeed.',
  },
  'n8n.workflow_disabled': {
    category: 'automation',
    severity: 'high',
    confirm: 2,
    title: (d) => `An n8n workflow is switched off: ${WORKFLOWS[d.subject][0]}`,
    what: (d) => `The workflow "${WORKFLOWS[d.subject][0]}" must be active, but it is switched off or missing.`,
    why: (d) => (WORKFLOWS[d.subject][1] === 'critical' ? 'Every automatic e-mail depends on it.' : 'The messages of this workflow are not sent.'),
    action: () => 'Open n8n, look at this workflow, and activate it unless someone switched it off on purpose.',
  },
  'n8n.workflow_failing': {
    category: 'automation',
    severity: 'high',
    title: (d) => `An n8n workflow keeps failing: ${WORKFLOWS[d.subject][0]}`,
    what: (d) => `The last ${d.size} runs of "${WORKFLOWS[d.subject][0]}" all failed.`,
    why: () => 'Its messages are probably not sent. Stitchly offers them again up to 10 times.',
    action: () => 'Open n8n → Executions, filter by this workflow and read the error of the newest run.',
  },

  // ---------------------------------------------------------------- backups
  'backup.overdue': {
    category: 'backup',
    severity: 'high',
    title: () => 'The daily backup is overdue',
    what: (d) => (d.age ? `The newest complete backup is ${d.age} old.` : 'There is no complete backup on the server.'),
    why: () => 'If the database were damaged now, everything since that backup would be lost.',
    action: () => 'On the server, read /var/log/stitchly/backup.log and run "sudo /opt/stitchly/scripts/backup.sh".',
  },
  'backup.failed': {
    category: 'backup',
    severity: 'high',
    title: () => 'The newest backup is not usable',
    what: (d) => ({ incomplete: 'The newest backup run stopped before it was complete.', files_missing: 'A database file of the newest backup is missing or empty.', checksum_failed: 'The newest backup does not match its own checksums.', not_copied: 'The newest backup was made, but it was probably not copied to Azure Blob Storage.' })[d.state],
    why: () => 'This backup cannot be relied on. Older backups are not affected.',
    action: () => 'On the server, read /var/log/stitchly/backup.log, remove the cause and run "sudo /opt/stitchly/scripts/backup.sh".',
  },
  'backup.restore_test': {
    category: 'backup',
    severity: 'low',
    title: () => 'No recent restore test',
    what: (d) => (d.age ? `The last successful restore test was ${d.age} ago.` : 'No successful restore test has been recorded.'),
    why: () => 'A backup that exists is not proof that it can be restored.',
    action: () => 'On the server, run "sudo /opt/stitchly/scripts/restore-test.sh". It restores into temporary containers and never touches the live data.',
  },

  // ---------------------------------------------------------------- server
  'host.silent': {
    category: 'infrastructure',
    severity: 'high',
    title: () => 'The server health check stopped reporting',
    what: (d) => `It normally reports every 5 minutes. The last report was ${d.since} ago.`,
    why: () => 'Problems with containers, backups, the disk or n8n would not be noticed.',
    action: () => 'On the server, run "sudo HEALTH_DRY=1 /opt/stitchly/scripts/health.sh" and check /etc/cron.d/stitchly.',
  },
  'api.outage': {
    category: 'infrastructure',
    severity: 'critical',
    title: () => 'The shop was unreachable',
    what: (d) => `The API or its database did not answer the server's health check for about ${d.lasted}. It works again.`,
    why: () => 'Customers could not use the shop during that time.',
    action: () => 'Look at "docker logs stitchly-api-1" and "docker logs stitchly-mongo-1" from that time.',
  },
  'infra.container_down': {
    ...infra('high'),
    title: (d) => `A service is down: ${d.subject}`,
    what: (d) => `The container "${d.subject}" is stopped, missing or unhealthy.`,
    why: (d) => `This affects ${CONTAINERS[d.subject][1]}.`,
    action: (d) => `On the server, run "docker logs --tail 100 stitchly-${d.subject}-1" to see why. Nothing is restarted by this monitoring.`,
  },
  'infra.container_restarted': {
    ...infra('medium'),
    confirm: 1,
    holdMs: 3600e3,
    title: (d) => `A service restarted by itself: ${d.subject}`,
    what: (d) => `Docker had to restart the container "${d.subject}".`,
    why: () => 'One restart is usually harmless. Repeated restarts point to a crash or too little memory.',
    action: (d) => `If it happens again, run "docker logs --tail 100 stitchly-${d.subject}-1" on the server.`,
  },
  'infra.container_memory': { ...infra('medium'), title: (d) => `A service is almost out of memory: ${d.subject}`, what: (d) => `The container "${d.subject}" uses more than 90 % of its memory limit.`, why: () => 'At 100 % it is stopped and restarted.' },
  'infra.api_public_down': infra('critical', 'The API cannot be reached from the internet', 'The public address of the API does not answer, although the API itself runs.', 'Customers cannot use the shop.', 'Check the Caddy container, the certificate and the DNS name of the API (deploy/azure/README.md).'),
  'infra.postgres_down': infra('high', 'PostgreSQL does not answer', 'The database of the support inbox does not accept connections.', 'The team cannot read or answer customer messages in Chatwoot.'),
  'infra.redis_down': infra('high', 'Redis does not answer', 'The queue of the support inbox does not answer.', 'Messages in Chatwoot are delayed or not delivered.'),
  'infra.redis_open': infra('high', 'Redis accepts connections without a password', 'The Redis of the support inbox answered without a login.', 'Its access protection is not working.'),
  'infra.waha_redis_down': infra('high', 'The WhatsApp queue does not answer', 'The Redis of the WhatsApp service does not answer.', 'WhatsApp messages do not reach the support inbox.'),
  'infra.waha_redis_open': infra('high', 'The WhatsApp queue accepts connections without a password', 'The Redis of the WhatsApp service answered without a login.', 'Its access protection is not working.'),
  'infra.waha_api_down': infra('high', 'The WhatsApp service does not answer', 'WAHA does not answer.', 'Customers get no answers on WhatsApp.'),
  'infra.waha_session': infra('high', 'WhatsApp is no longer connected', 'The WhatsApp session has failed or waits for a new QR code.', 'Customers get no answers on WhatsApp.', 'Open the WAHA dashboard through scripts/waha-tunnel.ps1 and link the phone again if it asks for a QR code.'),
  'infra.waha_firewall': infra('medium', 'The outbound limits of WhatsApp are missing', 'The firewall rules that limit the WhatsApp service are not in place.', 'The service could reach more of the internet than it needs.', 'On the server, run "sudo /opt/stitchly/scripts/waha-firewall.sh install".'),
  'infra.chatwoot_down': infra('high', 'The support inbox does not answer', 'Chatwoot, its database or its queue does not answer at its public address.', 'The team cannot answer customers, and chats are not handed over.'),
  'infra.memory_low': infra('medium', 'The server is almost out of memory', 'Less than 400 MB of memory is available.', 'Services may be stopped by the system.'),
  'infra.disk': {
    ...infra('medium'),
    confirm: 1,
    title: (d) => `The server's disk is ${d.percent} % full`,
    what: (d) => `${d.percent} % of the disk is used.`,
    why: () => 'When it is full, the database, new backups and uploads stop working.',
    action: () => 'On the server, run "sudo du -xh --max-depth=2 /var | sort -h | tail". Never delete Docker volumes or the newest backups.',
  },
  'infra.certificate': {
    ...infra('medium'),
    confirm: 1,
    title: () => 'The HTTPS certificate is not being renewed',
    what: (d) => (d.days < 1 ? 'The certificate of the API has expired or expires today.' : `The certificate of the API expires in ${d.days} ${d.days === 1 ? 'day' : 'days'}.`),
    why: () => 'With an expired certificate, browsers refuse to load the shop.',
    action: () => 'Caddy renews it by itself about 30 days before. Look at "docker logs stitchly-caddy-1" on the server.',
  },
};

// Problem codes a host report may contain, with the subjects allowed for them
export const PROBLEM_CODES = {
  ...Object.fromEntries(['container_down', 'container_restarted', 'container_memory'].map((c) => [c, Object.keys(CONTAINERS)])),
  ...Object.fromEntries(['api_public_down', 'postgres_down', 'redis_down', 'redis_open', 'waha_redis_down', 'waha_redis_open', 'waha_api_down', 'waha_session', 'waha_firewall', 'chatwoot_down', 'memory_low'].map((c) => [c, ['']])),
};

/** A finding: the signal, what it is about, and the numbers its texts need. */
export const finding = (signal, { subject = '', severity = SIGNALS[signal].severity, size = 1, ...data } = {}) => {
  const s = SIGNALS[signal];
  const d = { subject, size, ...data };
  return {
    fingerprint: `${signal}:${subject}`,
    signal,
    subject,
    size,
    severity,
    rank: rankOf(severity),
    category: s.category,
    title: s.title(d).slice(0, 140),
    what: s.what(d).slice(0, 600),
    why: s.why(d).slice(0, 400),
    action: s.action(d).slice(0, 500),
    reference: s.reference?.(d),
  };
};

/** "3 hours", "2 days" */
export const duration = (ms) => {
  const min = Math.max(1, Math.round(ms / 60e3));
  const [n, unit] = min < 120 ? [min, 'minute'] : min < 2880 ? [Math.round(min / 60), 'hour'] : [Math.round(min / 1440), 'day'];
  return `${n} ${unit}${n === 1 ? '' : 's'}`;
};
