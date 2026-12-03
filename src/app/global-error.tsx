'use client';

import { useEffect } from 'react';

export default function GlobalError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  useEffect(() => {
    console.error('GE Terminal global error boundary caught:', error);
  }, [error]);

  return (
    <html lang="en" className="dark">
      <body
        style={{
          margin: 0,
          minHeight: '100vh',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          padding: '24px',
          backgroundColor: '#080a12',
          color: '#f1f5f9',
          fontFamily: 'ui-sans-serif, system-ui, -apple-system, sans-serif',
        }}
      >
        <div
          style={{
            width: '100%',
            maxWidth: '440px',
            borderRadius: '12px',
            border: '1px solid rgba(251, 113, 133, 0.45)',
            backgroundColor: '#13172a',
            padding: '24px',
            boxShadow: '0 20px 50px rgba(0, 0, 0, 0.45)',
          }}
        >
          <div
            style={{
              fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
              fontSize: '13px',
              fontWeight: 700,
              letterSpacing: '0.06em',
              textTransform: 'uppercase',
              color: '#fb7185',
            }}
          >
            GE Terminal — Critical Error
          </div>
          <p style={{ marginTop: '8px', fontSize: '13px', color: '#94a3b8' }}>
            The application hit an unrecoverable root error. You can retry rendering or reload the page.
          </p>
          <div
            style={{
              marginTop: '14px',
              padding: '10px 12px',
              borderRadius: '8px',
              border: '1px solid #2a3254',
              backgroundColor: '#0d101d',
              fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
              fontSize: '11px',
              color: '#cbd5e1',
              wordBreak: 'break-word',
            }}
          >
            {error?.message || 'Unexpected root layout error'}
          </div>
          <div style={{ marginTop: '16px', display: 'flex', gap: '8px' }}>
            <button
              type="button"
              onClick={reset}
              style={{
                cursor: 'pointer',
                borderRadius: '8px',
                border: '1px solid #22d3ee',
                backgroundColor: 'rgba(34, 211, 238, 0.16)',
                color: '#cffafe',
                padding: '8px 14px',
                fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
                fontSize: '12px',
                fontWeight: 700,
              }}
            >
              Try Again
            </button>
            <button
              type="button"
              onClick={() => window.location.reload()}
              style={{
                cursor: 'pointer',
                borderRadius: '8px',
                border: '1px solid #2a3254',
                backgroundColor: '#0d101d',
                color: '#e2e8f0',
                padding: '8px 14px',
                fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
                fontSize: '12px',
                fontWeight: 700,
              }}
            >
              Reload Page
            </button>
          </div>
        </div>
      </body>
    </html>
  );
}
