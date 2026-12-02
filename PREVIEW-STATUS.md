# RataWata 2.0 preview

- Git branch: `ratawata-2.0-preview`
- Preview URL: https://ratawata-2-preview.dilanthasiriwardana2.workers.dev/
- Preview Worker source: `preview-worker.mjs`
- Wrangler config: `wrangler.preview.toml`
- Preview pages: homepage, RataWata article reader, and eight service pages under `/services/`.
- News API: preview Worker `/api/news`; it returns only rows with a verified editorial record and a non-empty Sinhala report.
- Preview D1 binding: `ratawata-newsroom-db` (`DB`). The preview Worker code contains SELECT-only queries; it has no INSERT/UPDATE/DELETE, admin routes, refresh endpoint, or cron triggers.
- Current approved report count at preview setup: 15.
- Service pages currently provide verified official-source links and clear notices. They do not yet ingest live jobs, gazette, exam, gold, fuel, or vehicle datasets into RataWata.
- Preview pages send `noindex,nofollow`; keep this until production release approval.
- The separate Pages project `ratawata-preview` was created, but Cloudflare Git integration returned an internal installation error. The working preview is hosted by the isolated Worker URL above.
- Production `ratawata.online`, production Worker `ratawata-newsroom-api`, production D1 database, and production Pages project were not changed by this preview deployment.
