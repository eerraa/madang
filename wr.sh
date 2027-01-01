#!/usr/bin/env bash
# Run wrangler for this project's own Cloudflare login: ignore any global Cloudflare API token, so a
# token for a different account in the shell is never used.
# If wrangler.local.json exists (not tracked: the name, KV namespace id and origin of one deployment),
# it is merged over wrangler.jsonc and wrangler runs with the merged file.
cd "$(dirname "$0")" || exit 1
cfg=()
if [ -f wrangler.local.json ]; then
  node wr-config.mjs || exit 1
  cfg=(--config .wrangler.merged.json)
fi
exec env -u CLOUDFLARE_API_TOKEN -u CF_API_TOKEN -u CLOUDFLARE_ACCOUNT_ID -u CLOUDFLARE_API_KEY -u CLOUDFLARE_EMAIL WRANGLER_HIDE_BANNER=true npx wrangler "$@" "${cfg[@]}"
