# manager-download-router

Cloudflare Worker that serves the **manager's own** self-update artifacts at
`https://codexapp.agentsmirror.com/manager/*`, so the in-app updater doesn't
depend on GitHub (slow/blocked for the mainland-China audience).

The manager uses its own buckets, separate from the Codex application mirror.

## IHEP S3 worker secrets
Create the manager's IHEP bucket, then set the worker's secrets so CN traffic is
presigned there:
```bash
cd cloudflare/manager-download-router
wrangler secret put SECONDARY_S3_ENDPOINT          # e.g. https://s3.ihep.ac.cn
wrangler secret put SECONDARY_S3_BUCKET
wrangler secret put SECONDARY_S3_ACCESS_KEY_ID
wrangler secret put SECONDARY_S3_SECRET_ACCESS_KEY
# optional: SECONDARY_S3_REGION (default "auto"), SECONDARY_S3_PREFIX
```

For publishing credentials and incident recovery see the [release runbook](../../docs/release.md).

Deploy this Worker revision before enabling the protected release workflow. The
release gate intentionally rejects an older Worker that cannot force and identify
both public backend branches.
