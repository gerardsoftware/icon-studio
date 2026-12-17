---
'@icon-studio/web': patch
---

## Bug Fixes

### Offline Service Worker Navigation

Replace the custom service worker with `@vite-pwa/tanstack` so cached navigations serve `/` directly instead of failing on Cloudflare’s `/index.html` redirect.
