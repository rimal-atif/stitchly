// Explicit removal of the automation events a test file caused.
//
// An event is removed ONLY when its payload refers, by exact database id, to a record the test file itself
// created (a test customer -> customer.registered / order.* events; a test product -> stock alerts), or when its
// eventId was recorded by the test. Nothing is ever matched by email, customer name or product name, so an event
// about a real customer or product can never be removed — even one with a similar name or email.
//
// Each test file calls this for its own records, so every file can also be run on its own.
const HEX_ID = /^[0-9a-f]{24}$/;
const EVENT_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

const cleanIds = (list, pattern) => [...new Set((list || []).filter(Boolean).map((v) => String(v?._id ?? v)).filter((v) => pattern.test(v)))];

/** Ids of the records matching `filter` in `collection` (used to capture a test's own fixtures before deleting them). */
export const idsOf = async (db, collection, filter) =>
  (await db.collection(collection).find(filter).project({ _id: 1 }).toArray()).map((d) => String(d._id));

/**
 * @param users     ids (or documents) of customers the test created
 * @param products  ids (or documents) of products the test created
 * @param eventIds  ids of events the test stored directly
 * @returns number of events removed
 */
export const removeTestEvents = async (db, { users = [], products = [], eventIds = [] } = {}) => {
  const or = [];
  const userIds = cleanIds(users, HEX_ID);
  const productIds = cleanIds(products, HEX_ID);
  const events = cleanIds(eventIds, EVENT_ID);
  if (userIds.length) or.push({ 'payload.customer.id': { $in: userIds } });
  if (productIds.length) or.push({ 'payload.product.id': { $in: productIds } });
  if (events.length) or.push({ eventId: { $in: events } });
  if (!or.length) return 0; // nothing identified -> nothing removed (never a broad delete)
  // Milestone 5: automation alerts and audit entries about the test customers' orders (matched by exact customer id)
  if (userIds.length) {
    const { ObjectId } = await import('mongodb');
    const oids = userIds.map((id) => new ObjectId(id));
    await db.collection('orderalerts').deleteMany({ customer: { $in: oids } });
    await db.collection('auditlogs').deleteMany({ $or: [{ customer: { $in: oids } }, { actor: { $in: oids } }] });
  }
  // Admin changes to the test's own products (matched by exact product id)
  if (productIds.length) await db.collection('auditlogs').deleteMany({ targetType: 'product', targetId: { $in: productIds } });
  const { deletedCount } = await db.collection('automationevents').deleteMany({ $or: or });
  return deletedCount;
};

/**
 * Removes the audit entries about a test's own products, categories and reviews (exact ids). Call it AFTER deleting
 * them through the API, because the deletion is recorded too.
 */
export const removeTestAudits = async (db, records = []) => {
  const ids = cleanIds(records, HEX_ID);
  return ids.length ? (await db.collection('auditlogs').deleteMany({ targetId: { $in: ids } })).deletedCount : 0;
};
