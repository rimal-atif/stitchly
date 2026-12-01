// Page navigation with a "Showing x–y of z" summary
function Pagination({ page, pages, total, limit, onChange }) {
  if (!total) return null;
  const from = (page - 1) * limit + 1;
  const to = Math.min(page * limit, total);

  // Show up to 5 page numbers around the current page
  const start = Math.max(1, Math.min(page - 2, pages - 4));
  const numbers = Array.from({ length: Math.min(5, pages) }, (_, i) => start + i);

  return (
    <nav className="pagination" aria-label="Pagination">
      <p className="pagination__info">
        Showing <strong>{from}–{to}</strong> of <strong>{total}</strong>
      </p>
      {pages > 1 && (
        <div className="pagination__pages">
          <button type="button" onClick={() => onChange(page - 1)} disabled={page <= 1}>
            Prev
          </button>
          {numbers.map((n) => (
            <button
              key={n}
              type="button"
              className={n === page ? 'is-current' : ''}
              aria-current={n === page ? 'page' : undefined}
              onClick={() => onChange(n)}
            >
              {n}
            </button>
          ))}
          <button type="button" onClick={() => onChange(page + 1)} disabled={page >= pages}>
            Next
          </button>
        </div>
      )}
    </nav>
  );
}

export default Pagination;
