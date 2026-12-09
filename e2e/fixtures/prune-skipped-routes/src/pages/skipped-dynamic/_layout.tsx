import type { ReactNode } from 'react';

export default function SkippedDynamicLayout({
  children,
}: {
  children: ReactNode;
}) {
  return (
    <div>
      <h3>Skipped Dynamic Layout</h3>
      {children}
    </div>
  );
}
