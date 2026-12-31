import { useRef, useState } from 'react';
import { flushSync } from 'react-dom';

/**
 * Shows a long list a page at a time. Moves focus to the first new item, because the
 * button moves (or disappears) and keyboard users would lose their place.
 * Items need `data-index` and must be focusable.
 */
export function useShowMore<T, Container extends HTMLElement>(items: T[], pageSize: number) {
  const [limit, setLimit] = useState(pageSize);
  const container = useRef<Container>(null);

  function showMore() {
    flushSync(() => setLimit(limit + pageSize));
    container.current?.querySelector<HTMLElement>(`[data-index="${limit}"]`)?.focus();
  }

  const nextCount = Math.min(pageSize, items.length - limit);
  return { visible: items.slice(0, limit), nextCount, showMore, container };
}
