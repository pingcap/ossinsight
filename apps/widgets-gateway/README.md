# Widgets gateway

Serves widget images for `next.ossinsight.io` during and after the OSSInsight shutdown, so READMEs that embed a widget never show a broken image.

The widget service itself (the archived `pingcap/ossinsight-next`) is not changed. The gateway sits in front of it.

## Modes

Set with the `WIDGET_MODE` environment variable.

| Mode | When | What a widget image request returns |
| --- | --- | --- |
| `notice` (default) | Until the shutdown | The live image from the widget service with a notice bar underneath. If the widget service fails, the last available snapshot is used. |
| `retired` | From the shutdown | The stored snapshot with a "shut down" bar underneath. Addresses without a snapshot get the bar on its own. The widget service is no longer contacted. |

Images requested by account ID or owner ID use `Cache-Control: no-store` so each request checks the current account-removal policy. After retirement, an unavailable account image returns the same notice as a missing snapshot. Routing middleware serves the unavailable response before the CDN cache, and the image handler also checks before contacting the snapshot store or renderer. If the standalone notice artwork or wording changes, run `npx tsx scripts/render-retired-notice.ts` in this directory to regenerate both color schemes.

Every other path is passed to the widget service by the rewrites in `vercel.json`.

The gateway supplies the same browser security headers on rewrites, images,
errors and account-removal responses. Widget sharing uses an image or picture
element and a link. Pages cannot be framed. A thumbnail is served only after
the renderer or snapshot provides a decodable PNG, at most 8 MiB and 16
megapixels, with either dimension at most 8,192 pixels. Point the gateway at the final renderer URL. When neither source
produces a usable image, clients receive a fixed plain-text error with
`Cache-Control: no-store`.

## Snapshots

The public gateway only reads snapshots. It can read all existing objects with the original `snapshots/<widget>/<base64url of the sorted query>.png` names. The notice in retired mode displays the date the operator last refreshed that image.

Before deploying this change or retiring the renderer, prepare a private JSON array of widget thumbnail addresses from the embed inventory you intend to preserve. Relative paths and full `https://next.ossinsight.io` widget URLs are accepted. For example:

```json
["/widgets/official/analyze-repo-stars-history/thumbnail.png?repo_id=42"]
```

Validate the inventory locally, then apply it from the writer environment while the original renderer is available:

```sh
pnpm --filter widgets-gateway refresh-snapshots ./inventory.json
pnpm --filter widgets-gateway refresh-snapshots ./inventory.json --apply
```

Use an absolute inventory path when running outside the gateway package. Existing object names can be matched to inventory entries by the widget name and the base64url-encoded query. A request for a new widget will still render live in notice mode; add it to the inventory to preserve it after retirement. Set `WIDGET_ORIGIN` to the original renderer and give the writer the same `SUPPRESSED_GITHUB_ACCOUNTS` as the gateway. Only the apply command needs the Blob write token. Each batch accepts up to 500 inventory entries, coalesces equivalent addresses, skips suppressed accounts, and stores up to 2 MiB per image and 64 MiB in total. Each replacement must decode as a PNG of at most 16 megapixels. A failed batch can be retried with the same inventory. Previously written paths are overwritten in place.

## Configuration

| Variable | Purpose |
| --- | --- |
| `WIDGET_MODE` | `notice` or `retired`. |
| `WIDGET_ORIGIN` | Address of the widget service. Defaults to its Vercel project address. |
| `BLOB_READ_WRITE_TOKEN` | Write credential for the operator refresh command. Existing gateways can still derive their public read URL from an attached store token. |
| `SNAPSHOT_BASE_URL` | Set the public Blob base URL on the gateway so it can read existing snapshots without a write credential. |
| `SUPPRESSED_GITHUB_ACCOUNTS` | Optional. `login:id,login:id` pairs for accounts whose owners asked to be removed. Their pages are withheld. Thumbnails use the unavailable response for the current operating mode. Deploy the same list to the web app, API server and gateway. Reload those deployments after changing the list and invalidate any previously cached public pages or images. Keep the list out of the repository. Unset or empty selects an empty list. Each configured entry must contain a login and a positive safe integer. An invalid entry stops initialization and reports only its position. |

## Shutdown day

1. Finish the inventory refresh, set `WIDGET_MODE=retired` and redeploy.
2. Check that a widget image shows its snapshot with the "shut down" bar and that a widget page such as `/widgets/official/analyze-repo-stars-history?repo_id=41986369` redirects to the announcement.

In retired mode the middleware serves only widget images and `robots.txt`; every other address, which used to be passed through to the widget service, gets a temporary redirect to the shutdown announcement. Roll back by setting `WIDGET_MODE=notice` and redeploying while the widget service is still up.

## Deployment

The Vercel project `ossinsight-widgets-gateway` is not connected to this repository, so nothing deploys on push. Deploy from this directory with the Vercel CLI:

```sh
vercel deploy --prod
```

The standalone deployment includes the shared account list parser. When changing it, copy `packages/types/src/github-account-list.ts` to `apps/widgets-gateway/lib/github-account-list.ts`. CI checks that their contents match.

## Development

```sh
pnpm --filter widgets-gateway check-types
pnpm --filter widgets-gateway test
```
