import type { ReactNode } from 'react';

export default function Root({ children }: { children: ReactNode }) {
  return (
    <html>
      <head>
        <meta charSet="utf-8" />
        <title>prune-skipped-routes</title>
      </head>
      <body>{children}</body>
    </html>
  );
}

export const getConfig = async () => ({
  render: 'static' as const,
});
