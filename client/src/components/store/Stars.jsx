// Read-only star rating, e.g. <Stars value={4.3} />  (supports half stars)
export function Stars({ value = 0, size = 16, label }) {
  const rounded = Math.round(value * 2) / 2;
  return (
    <span className="stars" role="img" aria-label={label || `${value.toFixed(1)} out of 5 stars`} style={{ '--star-size': `${size}px` }}>
      {[1, 2, 3, 4, 5].map((n) => {
        const fill = rounded >= n ? 'full' : rounded >= n - 0.5 ? 'half' : 'empty';
        return <span key={n} className={`star star--${fill}`} aria-hidden="true" />;
      })}
    </span>
  );
}

/**
 * Accessible star picker (radio buttons) for writing a review.
 */
export function StarInput({ value, onChange, error, name = 'rating' }) {
  const labels = ['Poor', 'Fair', 'Good', 'Very good', 'Excellent'];
  return (
    <fieldset className={`star-input ${error ? 'star-input--error' : ''}`}>
      <legend>Your rating *</legend>
      <div className="star-input__row">
        {[1, 2, 3, 4, 5].map((n) => (
          <label key={n} className={`star-input__star ${value >= n ? 'is-on' : ''}`} title={labels[n - 1]}>
            <input type="radio" name={name} value={n} checked={value === n} onChange={() => onChange(n)} />
            <span aria-hidden="true">★</span>
            <span className="sr-only">
              {n} star{n > 1 ? 's' : ''} — {labels[n - 1]}
            </span>
          </label>
        ))}
        {value > 0 && <span className="star-input__text">{labels[value - 1]}</span>}
      </div>
      {error && <p className="field__error">{error}</p>}
    </fieldset>
  );
}

export default Stars;
