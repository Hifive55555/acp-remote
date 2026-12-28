import { ChevronLeft, ChevronRight } from "lucide-react";
import { t } from "../lib/i18n";
import { paginationMarkers } from "../lib/pagination";

export function Pagination({
  page,
  pageCount,
  from,
  to,
  total,
  ariaLabel,
  onPageChange,
}: {
  page: number;
  pageCount: number;
  from: number;
  to: number;
  total: number;
  ariaLabel: string;
  onPageChange: (page: number) => void;
}) {
  if (pageCount <= 1) return null;
  return (
    <nav className="plugin-pagination" aria-label={ariaLabel}>
      <span className="plugin-pagination-summary">
        {t("Showing {from}–{to} of {total}", { from, to, total })}
      </span>
      <div className="plugin-pagination-controls">
        <button
          type="button"
          className="icon-btn plugin-pagination-arrow"
          disabled={page <= 1}
          onClick={() => onPageChange(page - 1)}
          aria-label={t("Previous page")}
          data-tooltip={t("Previous page")}
        >
          <ChevronLeft size={14} aria-hidden="true" />
        </button>
        {paginationMarkers(page, pageCount).map((marker, index) =>
          marker === "ellipsis" ? (
            <span
              key={`ellipsis-${index}`}
              className="plugin-pagination-ellipsis"
              aria-hidden="true"
            >
              …
            </span>
          ) : (
            <button
              type="button"
              key={marker}
              className={`plugin-pagination-page${marker === page ? " active" : ""}`}
              aria-current={marker === page ? "page" : undefined}
              aria-label={t("Page {page}", { page: marker })}
              onClick={() => {
                if (marker !== page) onPageChange(marker);
              }}
            >
              {marker}
            </button>
          ),
        )}
        <button
          type="button"
          className="icon-btn plugin-pagination-arrow"
          disabled={page >= pageCount}
          onClick={() => onPageChange(page + 1)}
          aria-label={t("Next page")}
          data-tooltip={t("Next page")}
        >
          <ChevronRight size={14} aria-hidden="true" />
        </button>
      </div>
    </nav>
  );
}
