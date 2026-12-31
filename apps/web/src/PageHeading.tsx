import { useEffect, useRef } from 'react';
import type { ReactNode } from 'react';
import { useLocation } from 'react-router';

/** Sets the tab title, and moves focus here after a link so keyboard users start at the top. */
export function PageHeading({ title, children }: { title: string; children: ReactNode }) {
  const heading = useRef<HTMLHeadingElement>(null);
  const isFirstPage = useLocation().key === 'default';
  const skipFocus = useRef(isFirstPage);

  useEffect(() => {
    document.title = `${title} - Deadlock Tracker`;
  }, [title]);

  useEffect(() => {
    if (!skipFocus.current) heading.current?.focus();
  }, []);

  return (
    <h1 ref={heading} tabIndex={-1}>
      {children}
    </h1>
  );
}
