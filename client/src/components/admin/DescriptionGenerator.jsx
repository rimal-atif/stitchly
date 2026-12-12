import { useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import { generateProductDescription, getErrorMessage, getFieldErrors } from '../../services/api.js';

/*
 * "Generate with AI" for the product description (admin product form).
 *
 * The category, product type, fabric, colours, sizes and name come from the form; the admin adds the design
 * or embroidery details and any extra facts. The server writes a suggestion from those facts only and drops
 * sentences with claims that were not supplied (composition, measurements, care, origin, hand-work, quality…).
 * The suggestion is only a preview: it replaces the description field when the admin chooses
 * "Use this description" (with a confirmation if the field already has text), and nothing is saved until the
 * product form itself is saved through the normal create/update flow.
 */
function DescriptionGenerator({ form, categoryName, onUse }) {
  const [open, setOpen] = useState(false);
  const [designDetails, setDesignDetails] = useState('');
  const [extraDetails, setExtraDetails] = useState('');
  const [suggestion, setSuggestion] = useState(null); // { description, removedClaims }
  const [confirming, setConfirming] = useState(false);
  const [used, setUsed] = useState(false);

  const generate = useMutation({
    mutationFn: generateProductDescription,
    onSuccess: (data) => {
      setSuggestion({ description: data.description, removedClaims: data.removedClaims || [] });
      setConfirming(false);
      setUsed(false);
    },
  });

  const missing = [!categoryName && 'a category', !designDetails.trim() && 'the design details'].filter(Boolean);
  const fieldErrors = generate.isError ? getFieldErrors(generate.error) : {};

  const run = () => {
    if (missing.length || generate.isPending) return;
    generate.mutate({
      name: form.name.trim() || undefined,
      category: categoryName,
      productType: form.productType,
      fabric: form.fabric.trim() || undefined,
      colors: form.colors,
      sizes: form.sizes,
      designDetails: designDetails.trim(),
      extraDetails: extraDetails.trim() || undefined,
    });
  };

  const use = () => {
    if (form.description.trim() && !confirming) {
      setConfirming(true);
      return;
    }
    onUse(suggestion.description);
    setConfirming(false);
    setUsed(true);
  };

  const discard = () => {
    setSuggestion(null);
    setConfirming(false);
    setUsed(false);
    generate.reset();
  };

  if (!open) {
    return (
      <button type="button" className="btn btn--ghost btn--sm ai-desc__open" onClick={() => setOpen(true)}>
        ✦ Generate with AI
      </button>
    );
  }

  return (
    <div className="ai-desc" role="group" aria-labelledby="ai-desc-title">
      <div className="ai-desc__head">
        <h3 id="ai-desc-title" className="ai-desc__title">
          ✦ AI description writer
        </h3>
        <button type="button" className="ai-desc__close" onClick={() => setOpen(false)} aria-label="Close the AI description writer">
          ×
        </button>
      </div>

      <p className="field__hint">
        Uses only the facts below. Category, type, fabric, colours and sizes are taken from this form:{' '}
        <strong>{[categoryName || 'no category yet', form.productType, form.fabric.trim(), form.colors.join(', '), form.sizes.length ? `sizes ${form.sizes.join(', ')}` : ''].filter(Boolean).join(' · ')}</strong>
      </p>

      <div className={`field ${fieldErrors.designDetails ? 'field--error' : ''}`}>
        <label htmlFor="ai-desc-design">Design or embroidery details *</label>
        <textarea
          id="ai-desc-design"
          rows={3}
          maxLength={600}
          value={designDetails}
          onChange={(e) => setDesignDetails(e.target.value)}
          placeholder="e.g. Floral thread embroidery on the neckline and sleeves, printed dupatta, straight trousers"
        />
        {fieldErrors.designDetails && <p className="field__error">{fieldErrors.designDetails}</p>}
      </div>
      <div className="field">
        <label htmlFor="ai-desc-extra">Other facts to include (optional)</label>
        <textarea
          id="ai-desc-extra"
          rows={2}
          maxLength={600}
          value={extraDetails}
          onChange={(e) => setExtraDetails(e.target.value)}
          placeholder="Only facts you know, e.g. 3-piece: shirt, dupatta and trousers"
        />
      </div>

      <div className="ai-desc__actions">
        <button type="button" className="btn btn--primary btn--sm" onClick={run} disabled={missing.length > 0 || generate.isPending}>
          {generate.isPending ? 'Writing…' : suggestion ? 'Regenerate' : 'Generate description'}
        </button>
        {missing.length > 0 && <span className="field__hint">Add {missing.join(' and ')} first.</span>}
      </div>

      {generate.isError && (
        <div className="form-alert" role="alert">
          {getErrorMessage(generate.error, 'Could not generate a description. Please try again.')}
          {Object.entries(fieldErrors)
            .filter(([k]) => k !== 'designDetails')
            .map(([k, v]) => (
              <div key={k}>{v}</div>
            ))}
        </div>
      )}

      {suggestion && (
        <div className="ai-desc__preview" aria-live="polite">
          <p className="ai-desc__label">Suggestion — review before using</p>
          <div className="ai-desc__text">{suggestion.description}</div>
          {suggestion.removedClaims.length > 0 && (
            <details className="ai-desc__removed">
              <summary>
                {suggestion.removedClaims.length} sentence{suggestion.removedClaims.length === 1 ? '' : 's'} removed (details you did not provide)
              </summary>
              <ul>
                {suggestion.removedClaims.map((r, i) => (
                  <li key={i}>
                    “{r.sentence}” — <em>{r.reason}</em>
                  </li>
                ))}
              </ul>
            </details>
          )}

          {confirming ? (
            <div className="ai-desc__confirm" role="alert">
              <span>Replace the current description with this suggestion?</span>
              <button type="button" className="btn btn--primary btn--sm" onClick={use}>
                Replace
              </button>
              <button type="button" className="btn btn--ghost btn--sm" onClick={() => setConfirming(false)}>
                Keep current
              </button>
            </div>
          ) : (
            <div className="ai-desc__actions">
              <button type="button" className="btn btn--primary btn--sm" onClick={use} disabled={used}>
                {used ? 'Added to the description' : 'Use this description'}
              </button>
              <button type="button" className="btn btn--ghost btn--sm" onClick={discard}>
                Discard
              </button>
            </div>
          )}
          {used && <p className="field__hint">The description field has been updated. You can still edit it — it is saved only when you save the product.</p>}
        </div>
      )}
    </div>
  );
}

export default DescriptionGenerator;
