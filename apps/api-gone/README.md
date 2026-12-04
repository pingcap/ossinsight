# API gone

Answers every request to `api.ossinsight.io` after the OSSInsight shutdown on December 4, 2026, so the API servers can be turned off.

Every path and method gets `410 Gone` with a short JSON notice:

```json
{
  "error": "gone",
  "message": "The OSSInsight API was shut down on December 4, 2026. The data behind it is available for download.",
  "data": "https://ossinsight.io/data",
  "announcement": "https://ossinsight.io/blog/ossinsight-is-shutting-down"
}
```

- `HEAD` gets the same status and headers without a body.
- A CORS preflight (`OPTIONS` with `Access-Control-Request-Method`) gets `204`. Browsers treat a failed preflight as a network error, so a page calling the API could not see the 410 otherwise.
- Responses carry `Access-Control-Allow-Origin: *` and the `Deprecation`, `Sunset` and `Link` headers that the API sent before the shutdown.
- Responses are the same for every address, so they may be cached: one hour in browsers, one day on the Vercel CDN.

`vercel.json` routes every path to `api/gone.ts`. Nothing in `public/` is served.

## Deployment

The Vercel project `ossinsight-api-gone` is not connected to this repository, so nothing deploys on push. Deploy from this directory with the Vercel CLI:

```sh
vercel deploy --prod
```

## Shutdown day

Done ahead of time, on November 28, 2026, without touching traffic:

- `api.ossinsight.io` is added to the project and verified through the `_vercel.ossinsight.io` TXT record, which holds one value per domain; add new values without removing the others.
- The CAA record on `api.ossinsight.io` allows `letsencrypt.org` as well as `amazon.com`, and Vercel issued the certificate through a DNS challenge (`vercel certs issue api.ossinsight.io --challenge-only`, then a TXT record at `_acme-challenge.api.ossinsight.io`). Vercel renews it on its own once traffic points at Vercel.
- `curl --resolve api.ossinsight.io:443:76.76.21.21 https://api.ossinsight.io/v1/trends/repos` already returns the 410 from Vercel.

On the day:

1. In DNS, replace the `api.ossinsight.io` records with a CNAME to `cname.vercel-dns.com`. A CNAME cannot share its name with other records, so the old address record and the CAA record on that name go in the same change.
2. Check that `curl -si https://api.ossinsight.io/gh/repo/pingcap/tidb` returns 410 from Vercel (`server: Vercel`).

To roll back, restore the previous records. Keep the old servers until the switch has been checked.

## Development

```sh
pnpm --filter api-gone check-types
pnpm --filter api-gone test
```
