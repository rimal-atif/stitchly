import { findReview, findReviewsByShortId, listReviews, setReviewStatus } from '../../reviewAdminService.js';
import { words } from '../args.js';
import { findProduct } from '../lookup.js';
import { pick, reviewItem, reviewNumber, reviewQuote } from '../format.js';
import { maskPersonal } from '../privacy.js';
import { askWhich, pointedAt } from './target.js';

/*
 * Showing or hiding a review. The review itself is never changed. Its text appears as a quotation in the preview, so the
 * admin sees which one it is; it is never given to the AI and never written to an audit record.
 */
const visibility = (approved) => (approved ? 'Visible in the shop' : 'Hidden');
const REVIEW = words(80, 'review number such as #a1b2c3, or the product name, exactly as the admin wrote it, or item:N from the previous answer; leave out when not given');

const moderation = ({ name, about, approve }) => ({
  name,
  about,
  args: { review: REVIEW },
  target: 'review',
  targetType: 'review',
  find: async ({ review }, ctx) => {
    const { lang } = ctx;
    const at = pointedAt('review', review, ctx);
    if (at.id) return { id: at.id };
    const status = approve ? 'hidden' : 'approved'; // only the reviews this would change
    const none = approve ? pick(lang, 'There is no hidden review to approve.', 'Approve karne ke liye koi hidden review nahi.') : pick(lang, 'There is no visible review to hide.', 'Hide karne ke liye koi visible review nahi.');
    if (at.choose) return askWhich(lang, 'review', (await Promise.all(at.choose.slice(0, 20).map(findReview))).filter(Boolean).map(reviewItem), none);
    if (!at.value) return askWhich(lang, 'review', (await listReviews({ status, limit: 10 })).reviews.map(reviewItem), none);

    const byNumber = await findReviewsByShortId(at.value.replace(/^(?:review\s*)?#?/i, '').trim());
    if (byNumber.length === 1) return { id: String(byNumber[0]._id) };
    if (byNumber.length) return askWhich(lang, 'review', byNumber.map(reviewItem), none);
    const product = await findProduct(at.value, []);
    if (!product.id) {
      return {
        ask: product.choices.length
          ? pick(lang, `Several products match "${at.value}". Please write the full product name or the review number.`, `"${at.value}" se kai products milte hain. Poora product name ya review number likhein.`)
          : pick(lang, `I could not find a review or product matching "${at.value}".`, `"${at.value}" se milta koi review ya product nahi mila.`),
        blocks: [],
      };
    }
    const { reviews, pagination } = await listReviews({ product: product.id, status, limit: 10 });
    return pagination.total === 1 ? { id: String(reviews[0]._id) } : askWhich(lang, 'review', reviews.map(reviewItem), none);
  },
  load: findReview,
  values: () => ({ values: {} }),
  blocked: (r, _values, lang) => (r.isApproved === approve ? pick(lang, `Review ${reviewNumber(r)} is already ${approve ? 'approved' : 'hidden'}. Nothing was changed.`, `Review ${reviewNumber(r)} pehle se ${approve ? 'approved' : 'hidden'} hai. Kuch change nahi hua.`) : ''),
  version: (r) => ({ isApproved: r.isApproved, updatedAt: new Date(r.updatedAt).toISOString() }),
  label: (r) => r.product?.name || 'Deleted product',
  card: (r, _values, lang) => ({
    title: approve ? pick(lang, 'Approve review', 'Review approve') : pick(lang, 'Hide review', 'Review hide'),
    target: { label: 'Review', value: reviewNumber(r), link: { to: '/admin/reviews' } },
    facts: [{ label: 'Product', value: r.product?.name || 'Deleted product' }, { label: 'Rating', value: `${r.rating} / 5` }, ...(r.comment ? [{ label: 'Review text', value: maskPersonal(reviewQuote(r)) }] : [])],
    changes: [{ label: 'Visibility', from: visibility(r.isApproved), to: visibility(approve) }],
    impact: [
      approve
        ? pick(lang, "Customers see the review, and it counts in the product's rating.", 'Customers ko review nazar aayega aur product ki rating mein shamil hoga.')
        : pick(lang, "Customers no longer see the review, and it no longer counts in the product's rating.", 'Customers ko review nazar nahi aayega aur product ki rating mein shamil nahi hoga.'),
      pick(lang, 'The text of the review is not changed.', 'Review ka text change nahi hota.'),
    ],
    warnings: [],
  }),
  run: (r, _values, { admin, unchangedSince }) => setReviewStatus(String(r._id), admin, approve, { unchangedSince }),
  snapshot: (r) => ({ isApproved: r.isApproved }),
  done: (r) => r.isApproved === approve,
  success: (r, _values, lang) => {
    const product = r.product?.name || 'Deleted product';
    return pick(lang, `Review ${reviewNumber(r)} (${product}) is now ${r.isApproved ? 'approved and visible' : 'hidden'}.`, `Review ${reviewNumber(r)} (${product}) ab ${r.isApproved ? 'approved hai aur nazar aa raha hai' : 'hidden hai'}.`);
  },
});

export default [
  moderation({ name: 'approve_review', about: 'Show one hidden customer review in the shop.', approve: true }),
  moderation({ name: 'hide_review', about: 'Hide one visible customer review from the shop.', approve: false }),
];
