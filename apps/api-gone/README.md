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

1. Add `api.ossinsight.io` to the project. If Vercel asks for a TXT verification record, add it to the existing `_vercel.ossinsight.io` TXT record without removing the values already there.
2. In DNS, replace the `api.ossinsight.io` records with a CNAME to `cname.vercel-dns.com`. A CNAME cannot share its name with other records, so the old address record and the CAA record on that name go in the same change. The CAA record only allows Amazon to issue certificates, which would also stop Vercel from issuing one.
3. Check that `curl -si https://api.ossinsight.io/gh/repo/pingcap/tidb` returns 410 from Vercel (`server: Vercel`).

To roll back, restore the previous records. Keep the old servers until the switch has been checked.

## Development

```sh
pnpm --filter api-gone check-types
pnpm --filter api-gone test
```
