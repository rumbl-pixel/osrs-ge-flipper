import type { Metadata, Viewport } from 'next';
import { Inter, JetBrains_Mono } from 'next/font/google';
import './globals.css';

const inter = Inter({
  subsets: ['latin'],
  variable: '--font-inter',
  display: 'swap',
});

const jetbrainsMono = JetBrains_Mono({
  subsets: ['latin'],
  variable: '--font-jetbrains-mono',
  display: 'swap',
});

export const metadata: Metadata = {
  title: 'GE Terminal — OSRS Bloomberg & FlipSmart Desk',
  description:
    'High-contrast obsidian & amber OSRS Grand Exchange trading desk, live Wiki corridor charts, 64-bit GE tax calculator, and FIFO bookkeeping.',
  manifest: '/manifest.json',
  appleWebApp: {
    capable: true,
    statusBarStyle: 'black-translucent',
    title: 'GE Terminal',
  },
};

export const viewport: Viewport = {
  themeColor: '#07080f',
  width: 'device-width',
  initialScale: 1,
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html
      lang="en"
      data-theme="cyberpunk"
      data-feel="glass"
      data-icon-size="lg"
      suppressHydrationWarning
      className={`dark ${inter.variable} ${jetbrainsMono.variable}`}
    >
      <head>
        <script
          dangerouslySetInnerHTML={{
            __html: `(function(){try{var r=localStorage.getItem('osrs_ge_ui_prefs_v1');if(!r)return;var p=JSON.parse(r);var d=document.documentElement;if(p.theme){d.setAttribute('data-theme',p.theme);d.classList.toggle('dark',p.theme!=='parchment'&&p.theme!=='nordic');}if(p.feel)d.setAttribute('data-feel',p.feel);if(p.iconSize)d.setAttribute('data-icon-size',p.iconSize);}catch(e){}})();`,
          }}
        />
      </head>
      <body className="min-h-screen bg-[var(--bg)] font-sans text-[var(--text)] antialiased selection:bg-[var(--accent-bg)] selection:text-[var(--accent-fg)]">
        {children}
      </body>
    </html>
  );
}
