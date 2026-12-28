export type PageSlice<T> = {
  items: T[];
  /** Clamped one-based current page. */
  page: number;
  pageCount: number;
  total: number;
  /** One-based index of the first item on this page, or 0 when empty. */
  from: number;
  /** One-based index of the last item on this page, or 0 when empty. */
  to: number;
};

/** Slice items into a page, clamping out-of-range page numbers safely. */
export function paginate<T>(
  items: readonly T[],
  page = 1,
  pageSize = 8,
): PageSlice<T> {
  const size = Math.max(1, Math.floor(pageSize) || 1);
  const total = items.length;
  const pageCount = Math.max(1, Math.ceil(total / size));
  const current = Math.min(Math.max(1, Math.floor(page) || 1), pageCount);
  const start = (current - 1) * size;
  const pageItems = items.slice(start, start + size);
  return {
    items: pageItems,
    page: current,
    pageCount,
    total,
    from: total ? start + 1 : 0,
    to: start + pageItems.length,
  };
}

/**
 * Page buttons for a pagination bar, keeping the first/last pages and the
 * current page's neighbourhood while folding the gaps into ellipses.
 */
export function paginationMarkers(
  page: number,
  pageCount: number,
): (number | "ellipsis")[] {
  const count = Math.max(1, Math.floor(pageCount) || 1);
  const current = Math.min(Math.max(1, Math.floor(page) || 1), count);
  if (count <= 7) {
    return Array.from({ length: count }, (_, index) => index + 1);
  }
  const pages = new Set<number>([1, count, current]);
  for (let neighbor = current - 1; neighbor <= current + 1; neighbor += 1) {
    if (neighbor > 1 && neighbor < count) pages.add(neighbor);
  }
  if (current <= 3) {
    pages.add(2);
    pages.add(3);
    pages.add(4);
  } else if (current >= count - 2) {
    pages.add(count - 1);
    pages.add(count - 2);
    pages.add(count - 3);
  }
  const sorted = [...pages]
    .filter((value) => value >= 1 && value <= count)
    .sort((left, right) => left - right);
  const markers: (number | "ellipsis")[] = [];
  let previous = 0;
  for (const value of sorted) {
    if (previous && value - previous > 1) markers.push("ellipsis");
    markers.push(value);
    previous = value;
  }
  return markers;
}
