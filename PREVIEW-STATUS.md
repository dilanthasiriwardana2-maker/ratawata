# RataWata 2.0 preview

- Git branch: `ratawata-2.0-preview`
- Preview Worker: `https://ratawata-2-preview.dilanthasiriwardana2.workers.dev`
- Preview source: `preview-worker.mjs`
- Preview pages: homepage, article reader, and eight service pages under `/services/`.
- News API: `https://newsroom.ratawata.online/api/news` (GET only from the preview site).
- Preview pages send `noindex,nofollow`; do not remove this until the production release is approved.
- The preview Worker only serves static HTML. It has no D1 binding, no admin routes, no cron jobs, and cannot write to the production database.
- The separate Pages project `ratawata-preview` was created, but Git integration could not be connected because Cloudflare returned an internal Git installation error. The working preview is therefore hosted by the isolated Worker URL above.
- The production domain `ratawata.online`, production Pages project `ratawata`, production Worker `ratawata-newsroom-api`, and production D1 database were not changed by this preview deployment.
