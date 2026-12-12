import { useEffect, useRef, useState } from 'react';
import { Link } from '@tanstack/react-router';
import { useMutation, useQuery } from '@tanstack/react-query';
import { getErrorMessage, getFieldErrors, getStylistOptions, getStylistRecommendations, imageUrl } from '../services/api.js';
import { useCart } from '../context/CartContext.jsx';
import { formatPKR } from '../utils/format.js';
import Price from '../components/store/Price.jsx';

/**
 * /stylist — AI Outfit Stylist.
 * The shopper describes the occasion, weather, style and budget; the server shortlists real products
 * from the shop (active, in stock, within budget), asks the AI to build outfits from them, checks every
 * pick and calculates the prices. Adding a piece uses the normal shopping bag (size/colour/stock are
 * checked again by the server).
 */

const STOCK_LABELS = { in_stock: 'In stock', low_stock: 'Only a few left', out_of_stock: 'Sold out' };
const TEXT_LIMITS = { color: 40, clothingType: 60, look: 80, instructions: 300 };
const EMPTY_FORM = { occasion: '', weather: '', style: '', budgetMin: '', budgetMax: '', color: '', clothingType: '', look: '', instructions: '' };

// The same checks as the server, so most mistakes are shown before anything is sent
const validate = (form, limits) => {
  const errors = {};
  if (!form.occasion) errors.occasion = 'Please choose the occasion';
  if (!form.weather) errors.weather = 'Please choose the weather';
  if (!form.style) errors.style = 'Please choose a style';
  const max = Number(form.budgetMax);
  const min = form.budgetMin === '' ? 0 : Number(form.budgetMin);
  if (form.budgetMax === '') errors.budgetMax = 'Please enter your maximum budget';
  else if (!Number.isFinite(max)) errors.budgetMax = 'Enter a number';
  else if (max < limits.min) errors.budgetMax = `At least ${formatPKR(limits.min)}`;
  else if (max > limits.max) errors.budgetMax = `At most ${formatPKR(limits.max)}`;
  if (!Number.isFinite(min) || min < 0) errors.budgetMin = 'Enter a positive number';
  else if (!errors.budgetMax && min > max) errors.budgetMin = 'Cannot be more than the maximum';
  return errors;
};

const toRequest = (form) => ({
  occasion: form.occasion,
  weather: form.weather,
  style: form.style,
  budgetMax: Math.floor(Number(form.budgetMax)),
  ...(form.budgetMin !== '' ? { budgetMin: Math.floor(Number(form.budgetMin)) } : {}),
  ...Object.fromEntries(['color', 'clothingType', 'look', 'instructions'].map((k) => [k, form[k].trim()]).filter(([, v]) => v)),
});

function ChoiceGroup({ name, legend, options, value, onChange, error }) {
  return (
    <fieldset className={`stylist-choices ${error ? 'is-invalid' : ''}`} aria-describedby={error ? `${name}-error` : undefined}>
      <legend className="stylist-choices__legend">{legend}</legend>
      <div className="stylist-choices__list">
        {options.map((option) => (
          <label key={option} className={`stylist-choice ${value === option ? 'is-selected' : ''}`}>
            <input type="radio" name={`stylist-${name}`} value={option} checked={value === option} onChange={() => onChange(name, option)} />
            <span>{option}</span>
          </label>
        ))}
      </div>
      {error && (
        <p className="field__error" id={`${name}-error`}>
          {error}
        </p>
      )}
    </fieldset>
  );
}

// One suggested piece: real product data, size/colour choice and "Add to bag"
function OutfitItem({ item }) {
  const { product, reason } = item;
  const cart = useCart();
  const [size, setSize] = useState(product.sizes.length === 1 ? product.sizes[0] : '');
  const [color, setColor] = useState(product.colors.length === 1 ? product.colors[0] : '');
  const [adding, setAdding] = useState(false);
  const [note, setNote] = useState('');
  const [error, setError] = useState('');
  const soldOut = product.stock <= 0;

  const add = async () => {
    if (adding || soldOut) return;
    if (product.sizes.length && !size) return setError('Please choose a size');
    if (product.colors.length && !color) return setError('Please choose a colour');
    setAdding(true);
    setError('');
    setNote('');
    try {
      const result = await cart.addItem({ productId: product._id, size, color, quantity: 1, productName: product.name });
      if (result) setNote('Added to your bag');
    } catch (err) {
      setError(getErrorMessage(err, 'Could not add this item to your bag.'));
    } finally {
      setAdding(false);
    }
  };

  const id = `${product._id}-${item.key}`;
  return (
    <li className="outfit-item">
      <Link to="/products/$id" params={{ id: product._id }} className="outfit-item__media">
        {product.images?.[0] ? <img src={imageUrl(product.images[0])} alt={product.name} loading="lazy" /> : <span aria-hidden="true">✳</span>}
      </Link>
      <div className="outfit-item__body">
        <p className="outfit-item__category">{product.category?.name}</p>
        <h4 className="outfit-item__name">
          <Link to="/products/$id" params={{ id: product._id }}>
            {product.name}
          </Link>
        </h4>
        <p className="outfit-item__price">
          <Price price={product.price} originalPrice={product.originalPrice} />
          <span className={`stock-dot stock-dot--${product.stockStatus}`}>{STOCK_LABELS[product.stockStatus]}</span>
        </p>
        {reason && <p className="outfit-item__reason">{reason}</p>}

        {cart.enabled ? (
          <div className="outfit-item__buy">
            {product.sizes.length > 0 && (
              <label className="outfit-item__select">
                <span className="sr-only">Size for {product.name}</span>
                <select id={`${id}-size`} value={size} onChange={(e) => { setSize(e.target.value); setError(''); }}>
                  <option value="">Size</option>
                  {product.sizes.map((s) => (
                    <option key={s} value={s}>{s}</option>
                  ))}
                </select>
              </label>
            )}
            {product.colors.length > 0 && (
              <label className="outfit-item__select">
                <span className="sr-only">Colour for {product.name}</span>
                <select id={`${id}-color`} value={color} onChange={(e) => { setColor(e.target.value); setError(''); }}>
                  <option value="">Colour</option>
                  {product.colors.map((c) => (
                    <option key={c} value={c}>{c}</option>
                  ))}
                </select>
              </label>
            )}
            <button type="button" className="btn btn--primary btn--sm" onClick={add} disabled={adding || soldOut}>
              {soldOut ? 'Sold out' : adding ? 'Adding…' : 'Add to bag'}
            </button>
          </div>
        ) : (
          <p className="outfit-item__note">Admin accounts cannot shop.</p>
        )}
        {note && (
          <p className="outfit-item__added" role="status">
            {note} · <Link to="/cart">View bag</Link>
          </p>
        )}
        {error && (
          <p className="field__error" role="alert">
            {error}
          </p>
        )}
      </div>
    </li>
  );
}

function OutfitCard({ outfit, budget }) {
  return (
    <article className="outfit-card">
      <header className="outfit-card__head">
        <span className={`outfit-card__label outfit-card__label--${outfit.label.split(' ')[0].toLowerCase()}`}>{outfit.label}</span>
        <h3 className="outfit-card__title">{outfit.title}</h3>
        {outfit.explanation && <p className="outfit-card__explanation">{outfit.explanation}</p>}
      </header>
      <ul className="outfit-card__items">
        {outfit.items.map((item, i) => (
          <OutfitItem key={item.product._id} item={{ ...item, key: i }} />
        ))}
      </ul>
      <footer className="outfit-card__totals">
        <div>
          <span>Outfit total</span>
          <strong>{formatPKR(outfit.total)}</strong>
        </div>
        <div>
          <span>Left in your budget</span>
          <strong>{formatPKR(outfit.remainingBudget)}</strong>
        </div>
        {outfit.belowMinimum && <p className="outfit-card__hint">Below your minimum of {formatPKR(budget.min)} — a lighter option.</p>}
      </footer>
    </article>
  );
}

function Stylist() {
  const optionsQuery = useQuery({ queryKey: ['store', 'stylist-options'], queryFn: getStylistOptions, staleTime: 60_000 });
  const options = optionsQuery.data;
  const [form, setForm] = useState(EMPTY_FORM);
  const [errors, setErrors] = useState({});
  const [lastRequest, setLastRequest] = useState(null);
  const resultsRef = useRef(null);

  const recommend = useMutation({ mutationFn: getStylistRecommendations });
  const result = recommend.data;

  // Bring the answer (or the loading state) into view
  useEffect(() => {
    if (recommend.isPending || recommend.isSuccess || recommend.isError) {
      resultsRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  }, [recommend.isPending, recommend.isSuccess, recommend.isError]);

  // Server-side field errors (should be rare: the form checks the same things first)
  const serverErrors = recommend.isError ? getFieldErrors(recommend.error) : {};
  const fieldError = (name) => errors[name] || serverErrors[name];

  const setField = (name, value) => {
    setForm((f) => ({ ...f, [name]: value }));
    setErrors((e) => ({ ...e, [name]: undefined }));
  };

  const run = (request) => {
    if (recommend.isPending) return;
    setLastRequest(request);
    recommend.mutate(request);
  };

  const submit = (e) => {
    e.preventDefault();
    const found = validate(form, options?.budget || { min: 500, max: 1000000 });
    setErrors(found);
    if (Object.keys(found).length) {
      document.querySelector('.stylist-form .is-invalid, .stylist-form .field--error')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      return;
    }
    run(toRequest(form));
  };

  // New ideas for the same request: the pieces already shown are passed as "try to avoid"
  const regenerate = () => {
    if (!lastRequest) return;
    const shown = (result?.outfits || []).flatMap((o) => o.items.map((i) => i.product._id));
    const avoidProductIds = [...new Set([...(lastRequest.avoidProductIds || []), ...shown])].slice(-24);
    run({ ...lastRequest, avoidProductIds });
  };

  const notConfigured = options && !options.configured;

  return (
    <>
      <section className="stylist-intro" aria-labelledby="stylist-title">
        <div className="container stylist-intro__inner">
          <div className="stylist-intro__copy">
            <p className="eyebrow eyebrow--light">AI Outfit Stylist</p>
            <h1 id="stylist-title" className="stylist-intro__title">
              Your personal <em>fashion</em> assistant
            </h1>
            <p className="stylist-intro__text">
              Tell us where you are going, the weather and your budget. Our stylist puts together complete looks using only
              pieces that are in stock at Stitchly right now — with real prices, sizes and colours.
            </p>
          </div>
          <ol className="stylist-intro__steps">
            <li><span>01</span>Describe the occasion</li>
            <li><span>02</span>Get up to three looks</li>
            <li><span>03</span>Add your favourites to the bag</li>
          </ol>
        </div>
      </section>

      <section className="store-section stylist-section">
        <div className="container stylist-layout">
          <form className="stylist-form panel" onSubmit={submit} noValidate>
            <h2 className="stylist-form__title">Your occasion</h2>

            {optionsQuery.isPending && <p className="stylist-muted">Loading the stylist…</p>}
            {optionsQuery.isError && (
              <div className="notice notice--error" role="alert">
                <p>{getErrorMessage(optionsQuery.error, 'Could not load the stylist.')}</p>
                <button type="button" className="btn btn--ghost btn--sm" onClick={() => optionsQuery.refetch()}>
                  Try again
                </button>
              </div>
            )}
            {notConfigured && (
              <div className="notice stylist-off" role="status">
                <p>
                  <strong>The AI stylist is not switched on yet.</strong> The shop owner still needs to connect the AI service.
                  Meanwhile, browse the <Link to="/shop">full collection</Link>.
                </p>
              </div>
            )}

            {options && (
              <>
                <ChoiceGroup name="occasion" legend="Occasion" options={options.occasions} value={form.occasion} onChange={setField} error={fieldError('occasion')} />
                <ChoiceGroup name="weather" legend="Weather" options={options.weathers} value={form.weather} onChange={setField} error={fieldError('weather')} />
                <ChoiceGroup name="style" legend="Style" options={options.styles} value={form.style} onChange={setField} error={fieldError('style')} />

                <fieldset className="stylist-budget">
                  <legend className="stylist-choices__legend">Budget (Rs)</legend>
                  <div className="stylist-budget__row">
                    <div className={`field ${fieldError('budgetMin') ? 'field--error' : ''}`}>
                      <label htmlFor="budgetMin">Minimum (optional)</label>
                      <input id="budgetMin" type="number" inputMode="numeric" min="0" step="100" placeholder="e.g. 3000" value={form.budgetMin} onChange={(e) => setField('budgetMin', e.target.value)} aria-invalid={Boolean(fieldError('budgetMin'))} />
                      {fieldError('budgetMin') && <p className="field__error">{fieldError('budgetMin')}</p>}
                    </div>
                    <div className={`field ${fieldError('budgetMax') ? 'field--error' : ''}`}>
                      <label htmlFor="budgetMax">Maximum</label>
                      <input id="budgetMax" type="number" inputMode="numeric" min={options.budget.min} step="100" placeholder="e.g. 15000" value={form.budgetMax} onChange={(e) => setField('budgetMax', e.target.value)} aria-invalid={Boolean(fieldError('budgetMax'))} required />
                      {fieldError('budgetMax') && <p className="field__error">{fieldError('budgetMax')}</p>}
                    </div>
                  </div>
                </fieldset>

                <details className="stylist-more">
                  <summary>More preferences (optional)</summary>
                  <div className="stylist-more__grid">
                    {[
                      ['color', 'Preferred colour', 'e.g. ivory, pastel, maroon'],
                      ['clothingType', 'Clothing type', 'e.g. kurta, 3-piece suit, lehenga'],
                      ['look', 'Preferred look', 'e.g. minimal, elegant, bold'],
                    ].map(([name, label, placeholder]) => (
                      <div key={name} className={`field ${fieldError(name) ? 'field--error' : ''}`}>
                        <label htmlFor={name}>{label}</label>
                        <input id={name} type="text" maxLength={TEXT_LIMITS[name]} placeholder={placeholder} value={form[name]} onChange={(e) => setField(name, e.target.value)} />
                        {fieldError(name) && <p className="field__error">{fieldError(name)}</p>}
                      </div>
                    ))}
                    <div className={`field stylist-more__wide ${fieldError('instructions') ? 'field--error' : ''}`}>
                      <label htmlFor="instructions">Anything else?</label>
                      <textarea id="instructions" rows="3" maxLength={TEXT_LIMITS.instructions} placeholder="e.g. modest sleeves, comfortable for a long evening" value={form.instructions} onChange={(e) => setField('instructions', e.target.value)} />
                      <p className="field__hint">{form.instructions.length}/{TEXT_LIMITS.instructions}</p>
                      {fieldError('instructions') && <p className="field__error">{fieldError('instructions')}</p>}
                    </div>
                  </div>
                </details>

                <button type="submit" className="btn btn--primary btn--block stylist-submit" disabled={recommend.isPending || notConfigured}>
                  {recommend.isPending ? 'Styling your looks…' : 'Style me'}
                </button>
                <p className="stylist-muted stylist-privacy">Only your style choices are sent to the AI — never your name or account details.</p>
              </>
            )}
          </form>

          <div className="stylist-results" ref={resultsRef} aria-live="polite" aria-busy={recommend.isPending}>
            {recommend.isIdle && (
              <div className="stylist-placeholder">
                <span className="stylist-placeholder__mark" aria-hidden="true">✳</span>
                <h2>Your looks will appear here</h2>
                <p>Choose an occasion, the weather, a style and your budget, then press “Style me”.</p>
              </div>
            )}

            {recommend.isPending && (
              <div className="stylist-loading" role="status">
                <p className="stylist-loading__text">
                  <span className="stylist-loading__dot" aria-hidden="true" />
                  Our stylist is browsing the collection for you… this can take up to a minute.
                </p>
                {[0, 1].map((i) => (
                  <div key={i} className="outfit-card outfit-card--skeleton" aria-hidden="true">
                    <div className="skeleton-line" style={{ width: '30%' }} />
                    <div className="skeleton-line" style={{ width: '60%', height: 22 }} />
                    <div className="outfit-skeleton-row">
                      <div className="skeleton" />
                      <div>
                        <div className="skeleton-line" />
                        <div className="skeleton-line" style={{ width: '70%' }} />
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            )}

            {recommend.isError && (
              <div className="stylist-error notice notice--error" role="alert">
                <p>{getErrorMessage(recommend.error, 'The stylist could not create outfits right now.')}</p>
                {Object.keys(serverErrors).length === 0 && lastRequest && (
                  <button type="button" className="btn btn--ghost btn--sm" onClick={() => run(lastRequest)}>
                    Try again
                  </button>
                )}
              </div>
            )}

            {recommend.isSuccess && result?.status === 'ok' && (
              <>
                <div className="stylist-summary">
                  <p className="eyebrow">Styled for you</p>
                  {result.summary && <p className="stylist-summary__text">{result.summary}</p>}
                  <p className="stylist-summary__budget">
                    Budget: {result.budget.min ? `${formatPKR(result.budget.min)} – ` : 'up to '}
                    {formatPKR(result.budget.max)}
                    {result.limitedStock && ' · fewer looks because the matching stock is limited'}
                  </p>
                </div>
                {result.outfits.map((outfit) => (
                  <OutfitCard key={outfit.label + outfit.title} outfit={outfit} budget={result.budget} />
                ))}
                <div className="stylist-again">
                  <button type="button" className="btn btn--ghost" onClick={regenerate} disabled={recommend.isPending}>
                    ↻ Show me different looks
                  </button>
                  <p className="stylist-muted">Prices and stock are checked again when you add an item to your bag.</p>
                </div>
              </>
            )}

            {recommend.isSuccess && result?.status === 'no_match' && (
              <div className="stylist-empty">
                <h2>No outfit fits just yet</h2>
                <p>{result.message}</p>
                {result.summary && <p className="stylist-muted">{result.summary}</p>}
                {result.closestAlternatives?.length > 0 && (
                  <>
                    <h3 className="stylist-empty__sub">Closest pieces — above your budget</h3>
                    <ul className="stylist-alts">
                      {result.closestAlternatives.map((p) => (
                        <li key={p._id}>
                          <Link to="/products/$id" params={{ id: p._id }} className="stylist-alt">
                            {p.images?.[0] && <img src={imageUrl(p.images[0])} alt="" loading="lazy" />}
                            <span className="stylist-alt__name">{p.name}</span>
                            <span className="stylist-alt__price">
                              {formatPKR(p.price)} <em>({formatPKR(p.overBudgetBy)} over your budget)</em>
                            </span>
                          </Link>
                        </li>
                      ))}
                    </ul>
                  </>
                )}
                <div className="stylist-again">
                  <button type="button" className="btn btn--ghost" onClick={() => lastRequest && run(lastRequest)}>
                    Try again
                  </button>
                  <Link to="/shop" className="btn btn--primary">
                    Browse the shop
                  </Link>
                </div>
              </div>
            )}
          </div>
        </div>
      </section>
    </>
  );
}

export default Stylist;
