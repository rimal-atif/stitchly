import { useCallback, useEffect, useState } from 'react';
import { Link, useLocation } from '@tanstack/react-router';
import { useAuth } from '../../context/AuthContext.jsx';
import { createReview, deleteReview, getErrorMessage, getFieldErrors, getProductReviews, updateReview } from '../../services/api.js';
import { formatDate } from '../../utils/format.js';
import { StarInput, Stars } from './Stars.jsx';

const COMMENT_MIN = 10;
const COMMENT_MAX = 1000;
const PAGE_SIZE = 5;

// Write / edit form for the customer's own review
function ReviewForm({ initial, onSubmit, onCancel, submitLabel }) {
  const [rating, setRating] = useState(initial?.rating || 0);
  const [comment, setComment] = useState(initial?.comment || '');
  const [errors, setErrors] = useState({});
  const [formError, setFormError] = useState('');
  const [saving, setSaving] = useState(false);

  const handleSubmit = async (e) => {
    e.preventDefault();
    const found = {};
    if (!rating) found.rating = 'Please choose a rating from 1 to 5 stars';
    const text = comment.trim();
    if (!text) found.comment = 'Please write a short review';
    else if (text.length < COMMENT_MIN) found.comment = `Your review must be at least ${COMMENT_MIN} characters`;
    else if (text.length > COMMENT_MAX) found.comment = `Your review cannot exceed ${COMMENT_MAX} characters`;
    setErrors(found);
    if (Object.keys(found).length) return;

    setSaving(true);
    setFormError('');
    try {
      await onSubmit({ rating, comment: text });
    } catch (err) {
      setErrors(getFieldErrors(err));
      setFormError(getErrorMessage(err, 'Could not save your review.'));
      setSaving(false);
    }
  };

  return (
    <form className="review-form" onSubmit={handleSubmit} noValidate>
      {formError && (
        <div className="form-alert" role="alert">
          {formError}
        </div>
      )}
      <StarInput value={rating} onChange={setRating} error={errors.rating} />
      <div className={`field ${errors.comment ? 'field--error' : ''}`}>
        <label htmlFor="review-comment">Your review *</label>
        <textarea
          id="review-comment"
          rows={4}
          value={comment}
          maxLength={COMMENT_MAX}
          onChange={(e) => setComment(e.target.value)}
          placeholder="How was the fabric, fit and colour?"
          aria-invalid={Boolean(errors.comment)}
        />
        <p className="field__hint">
          {comment.trim().length}/{COMMENT_MAX} · at least {COMMENT_MIN} characters
        </p>
        {errors.comment && <p className="field__error">{errors.comment}</p>}
      </div>
      <div className="review-form__actions">
        {onCancel && (
          <button type="button" className="btn btn--ghost" onClick={onCancel} disabled={saving}>
            Cancel
          </button>
        )}
        <button type="submit" className="btn btn--primary" disabled={saving}>
          {saving ? 'Saving…' : submitLabel}
        </button>
      </div>
    </form>
  );
}

/**
 * Reviews & ratings for one product: summary, distribution, list, and the customer's own review.
 * `onSummaryChange` lets the product page update its rating display after changes.
 */
function ReviewsSection({ productId, onSummaryChange }) {
  const { isCustomer, isAdmin, status } = useAuth();
  const location = useLocation();

  const [data, setData] = useState(null);
  const [extra, setExtra] = useState([]); // reviews loaded with "Show more"
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [mode, setMode] = useState('view'); // view | write | edit
  const [notice, setNotice] = useState('');
  const [confirmDelete, setConfirmDelete] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const result = await getProductReviews(productId, { limit: PAGE_SIZE, page: 1 });
      setData(result);
      setExtra([]);
      setPage(1);
      onSummaryChange?.(result.summary);
    } catch (err) {
      setError(getErrorMessage(err, 'Could not load reviews.'));
    } finally {
      setLoading(false);
    }
  }, [productId, onSummaryChange]);

  // Reload when the product changes or the user logs in/out (to fetch "my review")
  useEffect(() => {
    if (status !== 'checking') load();
  }, [load, status, isCustomer]);

  const loadMore = async () => {
    const next = page + 1;
    try {
      const result = await getProductReviews(productId, { limit: PAGE_SIZE, page: next });
      setExtra((prev) => [...prev, ...result.reviews]);
      setPage(next);
    } catch (err) {
      setError(getErrorMessage(err));
    }
  };

  const handleCreate = async (review) => {
    const res = await createReview(productId, review);
    setMode('view');
    setNotice(res.message);
    await load();
  };

  const handleUpdate = async (review) => {
    const res = await updateReview(data.myReview._id, review);
    setMode('view');
    setNotice(res.message);
    await load();
  };

  const handleDelete = async () => {
    try {
      const res = await deleteReview(data.myReview._id);
      setConfirmDelete(false);
      setNotice(res.message);
      await load();
    } catch (err) {
      setError(getErrorMessage(err));
    }
  };

  if (loading && !data) {
    return (
      <section className="reviews" id="reviews">
        <h2 className="reviews__title">Reviews</h2>
        <p className="muted">Loading reviews…</p>
      </section>
    );
  }

  if (!data) {
    return (
      <section className="reviews" id="reviews">
        <h2 className="reviews__title">Reviews</h2>
        <p className="form-alert">{error}</p>
      </section>
    );
  }

  const { summary, myReview } = data;
  const reviews = [...data.reviews, ...extra];
  const hasMore = page < data.pagination.pages;

  return (
    <section className="reviews" id="reviews" aria-labelledby="reviews-title">
      <h2 className="reviews__title" id="reviews-title">
        Reviews <span className="muted">({summary.count})</span>
      </h2>

      <div className="reviews__layout">
        {/* ---- Summary ---- */}
        <div className="reviews__summary">
          {summary.count > 0 ? (
            <>
              <p className="reviews__average">{summary.average.toFixed(1)}</p>
              <Stars value={summary.average} size={20} />
              <p className="muted">
                Based on {summary.count} review{summary.count === 1 ? '' : 's'}
              </p>
              <ul className="rating-bars" aria-label="Rating distribution">
                {[5, 4, 3, 2, 1].map((n) => {
                  const count = summary.distribution[n] || 0;
                  const pct = summary.count ? Math.round((count / summary.count) * 100) : 0;
                  return (
                    <li key={n}>
                      <span>{n}★</span>
                      <span className="rating-bars__track">
                        <span className="rating-bars__fill" style={{ width: `${pct}%` }} />
                      </span>
                      <span className="rating-bars__count">{count}</span>
                    </li>
                  );
                })}
              </ul>
            </>
          ) : (
            <p className="reviews__empty">No reviews yet. Be the first to review this product.</p>
          )}

          {/* ---- Who can write ---- */}
          <div className="reviews__cta">
            {isAdmin ? (
              <p className="muted">Admin accounts cannot write customer reviews.</p>
            ) : !isCustomer ? (
              <Link to="/login" state={{ from: `${location.pathname}#reviews` }} className="btn btn--ghost btn--block">
                Log in to write a review
              </Link>
            ) : !myReview && mode !== 'write' ? (
              <button type="button" className="btn btn--primary btn--block" onClick={() => setMode('write')}>
                Write a review
              </button>
            ) : null}
          </div>
        </div>

        {/* ---- List ---- */}
        <div className="reviews__list">
          {notice && (
            <div className="notice notice--success" role="status">
              <p>{notice}</p>
              <button type="button" className="notice__close" onClick={() => setNotice('')} aria-label="Dismiss">
                ×
              </button>
            </div>
          )}
          {error && <p className="form-alert">{error}</p>}

          {mode === 'write' && (
            <div className="review-card review-card--form">
              <h3>Write your review</h3>
              <ReviewForm onSubmit={handleCreate} onCancel={() => setMode('view')} submitLabel="Submit review" />
            </div>
          )}

          {myReview && (
            <div className="review-card review-card--mine">
              {mode === 'edit' ? (
                <>
                  <h3>Edit your review</h3>
                  <ReviewForm initial={myReview} onSubmit={handleUpdate} onCancel={() => setMode('view')} submitLabel="Save changes" />
                </>
              ) : (
                <>
                  <div className="review-card__head">
                    <div>
                      <p className="review-card__author">
                        Your review
                        {!myReview.isApproved && (
                          <span className="review-status">{data.requiresApproval ? 'Awaiting approval' : 'Hidden by the store'}</span>
                        )}
                      </p>
                      <Stars value={myReview.rating} />
                    </div>
                    <time className="muted">{formatDate(myReview.updatedAt || myReview.createdAt)}</time>
                  </div>
                  <p className="review-card__text">{myReview.comment}</p>
                  {confirmDelete ? (
                    <div className="review-card__confirm" role="alert">
                      <span>Delete your review permanently?</span>
                      <button type="button" className="btn btn--ghost btn--sm-store" onClick={() => setConfirmDelete(false)}>
                        Keep it
                      </button>
                      <button type="button" className="btn btn--danger btn--sm-store" onClick={handleDelete}>
                        Delete
                      </button>
                    </div>
                  ) : (
                    <div className="review-card__actions">
                      <button type="button" className="text-arrow" onClick={() => setMode('edit')}>
                        Edit
                      </button>
                      <button type="button" className="text-arrow text-arrow--danger" onClick={() => setConfirmDelete(true)}>
                        Delete
                      </button>
                    </div>
                  )}
                </>
              )}
            </div>
          )}

          {reviews
            .filter((r) => !r.isMine)
            .map((r) => (
              <article key={r._id} className="review-card">
                <div className="review-card__head">
                  <div>
                    <p className="review-card__author">{r.reviewer}</p>
                    <Stars value={r.rating} />
                  </div>
                  <time className="muted" dateTime={r.createdAt}>
                    {formatDate(r.createdAt)}
                  </time>
                </div>
                <p className="review-card__text">{r.comment}</p>
              </article>
            ))}

          {hasMore && (
            <button type="button" className="btn btn--ghost reviews__more" onClick={loadMore}>
              Show more reviews
            </button>
          )}
        </div>
      </div>
    </section>
  );
}

export default ReviewsSection;
