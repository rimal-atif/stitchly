import { LOW_STOCK_THRESHOLD } from '../../config/productOptions.js';

export function ActiveBadge({ active }) {
  return <span className={`status-badge ${active ? 'status-badge--on' : 'status-badge--off'}`}>{active ? 'Active' : 'Inactive'}</span>;
}

export function StockBadge({ stock }) {
  if (stock <= 0) return <span className="stock stock--out">Out of stock</span>;
  if (stock <= LOW_STOCK_THRESHOLD) return <span className="stock stock--low">{stock} · Low</span>;
  return <span className="stock">{stock} in stock</span>;
}
