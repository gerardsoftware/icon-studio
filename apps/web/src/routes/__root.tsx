import { HeadContent, Scripts, createRootRoute } from '@tanstack/react-router';
import type { ReactNode } from 'react';

import { Splash, SplashStyles } from '#components/splash';
import { ThemeBootScript } from '#studio/theme';

export const Route = createRootRoute({
  head: () => ({
    links: [
      { rel: 'icon', href: '/favicon.ico', sizes: '48x48' },
      { rel: 'icon', href: '/favicon-16.png', type: 'image/png', sizes: '16x16' },
      { rel: 'icon', href: '/favicon-32.png', type: 'image/png', sizes: '32x32' },
      { rel: 'icon', href: '/favicon.svg', type: 'image/svg+xml', sizes: 'any' },
      { rel: 'apple-touch-icon', href: '/apple-touch-icon.png' },
      { rel: 'manifest', href: '/manifest.webmanifest' },
    ],
    meta: [
      { charSet: 'utf8' },
      { name: 'viewport', content: 'width=device-width, initial-scale=1' },
      { name: 'color-scheme', content: 'light dark' },
      { name: 'theme-color', content: '#ffffff' },
      { title: 'Icon Studio' },
    ],
  }),
  shellComponent: RootDocument,
});

function RootDocument({ children }: { readonly children: ReactNode }) {
  return (
    // The boot script sets the `dark` class and `data-mode` before hydration, so React must not flag them as mismatches.
    <html lang="en" suppressHydrationWarning>
      <head>
        {/* Runs before first paint so the page never flashes the wrong theme. */}
        <script dangerouslySetInnerHTML={{ __html: ThemeBootScript }} />
        <style>{SplashStyles}</style>
        <HeadContent />
      </head>
      <body>
        <div id="studio-root">{children}</div>
        <Splash />
        <Scripts />
      </body>
    </html>
  );
}
