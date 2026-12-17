import './globals.css';
import type { Metadata, Viewport } from 'next';
import { connection } from 'next/server';
import CircuitBackground from './components/CircuitBackground';
import { getSiteConfig } from '@/lib/db';
import { siteConfig as defaults } from '@/lib/siteConfig';
import { isPrivate } from '@/lib/siteMode';

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  viewportFit: 'cover',
};

export async function generateMetadata(): Promise<Metadata> {
  // Read per request: the site can be switched between public and private at any time.
  await connection();
  const raw = getSiteConfig();
  const name  = raw.name  || defaults.name;
  const badge = raw.badge_title || defaults.title;
  const priv  = isPrivate();
  const bio   = priv ? 'Sign in' : raw.bio || defaults.bio;

  return {
    title: `${name} — ${badge}`,
    description: bio,
    ...(priv ? { robots: { index: false, follow: false } } : {}),
    manifest: '/manifest.webmanifest',
    icons: {
      icon: '/favicon.png',
      apple: '/icons/apple-touch-icon-180x180.png',
    },
    appleWebApp: {
      capable: true,
      statusBarStyle: 'black',
      title: name,
    },
    other: {
      'mobile-web-app-capable': 'yes',
    },
  };
}

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>
        <CircuitBackground />
        {children}
      </body>
    </html>
  );
}
