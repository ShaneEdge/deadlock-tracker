import { useEffect, useRef } from 'react';
import type { ReactNode } from 'react';

export function GoalHeading({ moveFocus, children }: { moveFocus: boolean; children: ReactNode }) {
  const heading = useRef<HTMLHeadingElement>(null);
  const focusOnce = useRef(moveFocus);
  useEffect(() => {
    if (focusOnce.current) heading.current?.focus();
  }, []);
  return (
    <h2 id="goal-heading" ref={heading} tabIndex={-1}>
      {children}
    </h2>
  );
}
