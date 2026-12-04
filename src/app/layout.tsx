import type { Metadata, Viewport } from 'next';
import { Atkinson_Hyperlegible, Inter, JetBrains_Mono } from 'next/font/google';
import './globals.css';

const atkinson = Atkinson_Hyperlegible({
  subsets: ['latin'],
  weight: ['400', '700'],
  variable: '--font-atkinson',
  display: 'swap',
});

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
  title: 'GE Terminal — OSRS Grand Exchange Desk',
  description:
    'Clean Gielinor Gains-inspired OSRS Grand Exchange flipping desk & toggleable Bloomberg terminal, live Wiki corridor charts, 64-bit GE tax calculator, and FIFO bookkeeping.',
  manifest: '/manifest.json',
  appleWebApp: {
    capable: true,
    statusBarStyle: 'black-translucent',
    title: 'GE Terminal',
  },
};

export const viewport: Viewport = {
  themeColor: '#000000',
  width: 'device-width',
  initialScale: 1,
  viewportFit: 'cover',
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html
      lang="en"
      data-mode="clean"
      data-theme="clean-dark"
      data-feel="clean"
      data-icon-size="lg"
      suppressHydrationWarning
      className={`dark ${atkinson.variable} ${inter.variable} ${jetbrainsMono.variable}`}
    >
      <head>
        <script
          dangerouslySetInnerHTML={{
            __html: `(function(){try{var r=localStorage.getItem('osrs_ge_ui_prefs_v2');if(!r)return;var p=JSON.parse(r);var d=document.documentElement;if(p.mode==='clean'||p.mode==='bloomberg'){d.setAttribute('data-mode',p.mode);}if(p.theme){d.setAttribute('data-theme',p.theme);d.classList.toggle('dark',p.theme!=='clean-light'&&p.theme!=='parchment'&&p.theme!=='nordic');}if(p.feel)d.setAttribute('data-feel',p.feel);if(p.iconSize)d.setAttribute('data-icon-size',p.iconSize);}catch(e){}})();`,
          }}
        />
      </head>
      <body className="min-h-screen bg-[var(--bg)] font-sans text-[var(--text)] antialiased selection:bg-[var(--accent-bg)] selection:text-[var(--accent-fg)]">
        {children}
      </body>
    </html>
  );
}
