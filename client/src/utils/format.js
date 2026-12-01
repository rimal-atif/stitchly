// Prices are always Pakistani Rupees
export const formatPKR = (amount) =>
  `Rs ${Number(amount || 0).toLocaleString('en-PK', { maximumFractionDigits: 0 })}`;

// "Size M · Rose", "Free Size · Gold", "One option"
export const formatVariant = (size, color) =>
  [size && (/size/i.test(size) ? size : `Size ${size}`), color].filter(Boolean).join(' · ') || 'One option';

export const formatDate = (value) =>
  value ? new Date(value).toLocaleDateString('en-PK', { day: 'numeric', month: 'short', year: 'numeric' }) : '—';

// Builds readable names such as "Eastern Wear › Kurtas" for a flat list of categories
export const buildCategoryLabels = (categories = []) => {
  const byId = Object.fromEntries(categories.map((c) => [c._id, c]));
  const labelFor = (cat, depth = 0) => {
    const parentId = cat.parentCategory?._id || cat.parentCategory;
    const parent = parentId && byId[parentId];
    if (!parent || depth > 5) return cat.name;
    return `${labelFor(parent, depth + 1)} › ${cat.name}`;
  };
  return categories
    .map((c) => ({ ...c, label: labelFor(c) }))
    .sort((a, b) => a.label.localeCompare(b.label));
};

// "28 Nov 2026, 3:45 pm"
export const formatDateTime = (value) =>
  value
    ? new Date(value).toLocaleString('en-PK', { day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit' })
    : '—';
