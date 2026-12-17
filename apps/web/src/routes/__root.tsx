import { HeadContent, Scripts, createRootRoute } from '@tanstack/react-router';
import type { ReactNode } from 'react';

import { Splash, SplashStyles } from '#components/splash';
import { SiteUrl } from '#lib/site';
import { ThemeBootScript } from '#studio/theme';

const Title = 'Icon Studio – Design and Export App Icons';
const Description =
  'Design icons with layered artwork and export them for the web, iOS, Android, Windows, and macOS. Work locally in your browser, even offline.';
const ImageAlt = 'Icon Studio’s orange stack icon with alignment guides on a dotted canvas.';
const Preview = import.meta.env.VITE_DEPLOY_STAGE === 'preview';

export const Route = createRootRoute({
  head: () => ({
    links: [
      { rel: 'canonical', href: SiteUrl },
      { rel: 'icon', href: '/favicon.ico', sizes: '48x48' },
      { rel: 'icon', href: '/favicon-16.png', type: 'image/png', sizes: '16x16' },
      { rel: 'icon', href: '/favicon-32.png', type: 'image/png', sizes: '32x32' },
      { rel: 'icon', href: '/favicon.svg', type: 'image/svg+xml', sizes: 'any' },
      { rel: 'apple-touch-icon', sizes: '180x180', href: '/apple-touch-icon.png' },
      { rel: 'manifest', href: '/manifest.webmanifest' },
    ],
    meta: [
      { charSet: 'utf8' },
      { name: 'viewport', content: 'width=device-width, initial-scale=1' },
      { name: 'color-scheme', content: 'light dark' },
      { name: 'theme-color', content: '#ffffff' },
      { title: Title },
      { name: 'description', content: Description },
      { name: 'author', content: 'Gerard Software' },
      { name: 'robots', content: Preview ? 'noindex, nofollow' : 'index, follow, max-image-preview:large' },
      { name: 'application-name', content: 'Icon Studio' },
      { name: 'mobile-web-app-capable', content: 'yes' },
      { name: 'apple-mobile-web-app-capable', content: 'yes' },
      { name: 'apple-mobile-web-app-title', content: 'Icon Studio' },
      { name: 'apple-mobile-web-app-status-bar-style', content: 'default' },
      { property: 'og:type', content: 'website' },
      { property: 'og:site_name', content: 'Icon Studio' },
      { property: 'og:locale', content: 'en_US' },
      { property: 'og:url', content: SiteUrl },
      { property: 'og:title', content: Title },
      { property: 'og:description', content: Description },
      { property: 'og:image', content: `${SiteUrl}og.png` },
      { property: 'og:image:type', content: 'image/png' },
      { property: 'og:image:width', content: '1200' },
      { property: 'og:image:height', content: '630' },
      { property: 'og:image:alt', content: ImageAlt },
      { name: 'twitter:card', content: 'summary_large_image' },
      { name: 'twitter:title', content: Title },
      { name: 'twitter:description', content: Description },
      { name: 'twitter:image', content: `${SiteUrl}twitter.png` },
      { name: 'twitter:image:alt', content: ImageAlt },
    ],
    scripts: [
      {
        type: 'application/ld+json',
        children: JSON.stringify({
          '@context': 'https://schema.org',
          '@type': 'WebApplication',
          name: 'Icon Studio',
          description: Description,
          url: SiteUrl,
          image: `${SiteUrl}og.png`,
          applicationCategory: 'DesignApplication',
          operatingSystem: 'Any',
          inLanguage: 'en',
          publisher: { '@type': 'Organization', name: 'Gerard Software' },
        }),
      },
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
