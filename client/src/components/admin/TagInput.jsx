import { useState } from 'react';
import Icon from './Icon.jsx';

/**
 * Lets the admin build a list of short values (sizes, colours).
 * Type and press Enter or comma to add; click × to remove; click a suggestion to add it quickly.
 */
function TagInput({ id, label, values, onChange, suggestions = [], placeholder, error, hint }) {
  const [draft, setDraft] = useState('');

  const has = (v) => values.some((x) => x.toLowerCase() === v.toLowerCase());

  const add = (raw) => {
    const parts = raw
      .split(',')
      .map((p) => p.trim())
      .filter(Boolean);
    const next = [...values];
    parts.forEach((p) => {
      if (p.length <= 30 && !next.some((x) => x.toLowerCase() === p.toLowerCase())) next.push(p);
    });
    if (next.length !== values.length) onChange(next.slice(0, 20));
    setDraft('');
  };

  const remove = (v) => onChange(values.filter((x) => x !== v));

  const handleKeyDown = (e) => {
    if (e.key === 'Enter' || e.key === ',') {
      e.preventDefault();
      if (draft.trim()) add(draft);
    } else if (e.key === 'Backspace' && !draft && values.length) {
      remove(values[values.length - 1]);
    }
  };

  const remaining = suggestions.filter((s) => !has(s));

  return (
    <div className={`field ${error ? 'field--error' : ''}`}>
      <label htmlFor={id}>{label}</label>
      <div className="tag-input">
        {values.map((v) => (
          <span key={v} className="chip">
            {v}
            <button type="button" onClick={() => remove(v)} aria-label={`Remove ${v}`}>
              <Icon name="close" size={12} />
            </button>
          </span>
        ))}
        <input
          id={id}
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={handleKeyDown}
          onBlur={() => draft.trim() && add(draft)}
          placeholder={values.length ? '' : placeholder}
        />
      </div>
      {remaining.length > 0 && (
        <div className="tag-suggestions">
          {remaining.map((s) => (
            <button key={s} type="button" className="tag-suggestion" onClick={() => add(s)}>
              + {s}
            </button>
          ))}
        </div>
      )}
      {hint && !error && <p className="field__hint">{hint}</p>}
      {error && <p className="field__error">{error}</p>}
    </div>
  );
}

export default TagInput;
