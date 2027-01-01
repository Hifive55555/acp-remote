/**
 * Roving focus index for a vertical ARIA menu. Returns the next item index for
 * arrow/Home/End keys, or null when the key is not a navigation key (or there
 * are no items). Arrow keys wrap around the ends of the menu.
 */
export function menuFocusIndex(current: number, count: number, key: string): number | null {
  if (count <= 0) return null;
  const index = current >= 0 && current < count ? current : -1;
  switch (key) {
    case "ArrowDown":
      return index < 0 ? 0 : (index + 1) % count;
    case "ArrowUp":
      return index < 0 ? count - 1 : (index - 1 + count) % count;
    case "Home":
      return 0;
    case "End":
      return count - 1;
    default:
      return null;
  }
}
