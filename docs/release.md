# Release operations

## Local macOS signing

```bash
npm run tauri build                 # or: npm run tauri:build:mac (build + icon)
export APPLE_SIGNING_IDENTITY="Developer ID Application: NAME (TEAMID)"
export AC_API_KEY_ID=... AC_API_ISSUER_ID=... AC_API_KEY=/path/AuthKey.p8
export TAURI_SIGNING_PRIVATE_KEY=...   # updater key (optional locally)
bash scripts/finalize-macos.sh aarch64-apple-darwin
```

Omit the `AC_API_*` vars to skip notarization for a quick local dev finalize.

## Mirror recovery

The release workflow has one repository-wide `release-latest-*` concurrency lane
with `queue: max`, so every pending tag remains queued instead of a third tag
replacing the second. This single-writer lane and the promotion-only credential
names are a correctness boundary because IHEP does not enforce conditional
writes. Do not run another credentialed promotion workflow outside this lane.
R2 CAS and the before/after ownership checks are defense in depth for accidental
overlap; they are not a claim of an atomic transaction across providers.
`mirror-stage-summary.json`,
`mirror-verification-summary.json`, and `mirror-promotion-summary.json` are shown
in the job summary and retained as workflow artifacts for 90 days. If a runner is
hard-killed after the R2 CAS but before IHEP follows, rerun that release or a newer
one: the new run reclaims R2 with CAS and converges IHEP. A hard kill during an
out-of-policy concurrent follower race can still leave IHEP temporarily stale;
rerunning the release currently authoritative in R2 is the recovery procedure.

### Emergency mirror downgrade

A normal old-tag rerun can never downgrade the mirror. For an incident rollback:

1. Open the current `Release` workflow and dispatch it from the repository's
   **default branch** (never select the historical tag's workflow revision).
2. Set `target_tag` to the already-published `vX.Y.Z` release to restore.
3. Enable `allow_mirror_downgrade`.
4. Enter a concrete `mirror_downgrade_reason` (at least 10 characters).

The workflow downloads the target release's original assets instead of rebuilding
them. The target GitHub Release must be immutable and expose canonical SHA-256
digests; older mutable releases must first be migrated through an explicitly
reviewed process and cannot be used directly. The script rejects the override on
tag-push events or without GitHub actor/run metadata. The triggering actor (plus
the original workflow actor on a rerun), reason, whether the override was actually
used, and the run URL are written to the promotion audit and job summary.

## Required GitHub Actions secrets

| Secret | What |
|---|---|
| `APPLE_CERTIFICATE` | base64 of your `Developer ID Application` **.p12** |
| `APPLE_CERTIFICATE_PASSWORD` | password for that .p12 |
| `APPLE_SIGNING_IDENTITY` | `Developer ID Application: NAME (TEAMID)` |
| `KEYCHAIN_PASSWORD` | any throwaway password for the temp keychain |
| `AC_API_KEY_ID` | App Store Connect API key id |
| `AC_API_ISSUER_ID` | App Store Connect issuer id |
| `AC_API_KEY_BASE64` | base64 of the `AuthKey_XXXX.p8` |
| `TAURI_SIGNING_PRIVATE_KEY` | updater private key |
| `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` | its password (empty if none) |
| `IMMUTABLE_RELEASES_READ_TOKEN` | fine-grained token used only to read this repository's Immutable Releases setting; grant **Administration: read-only** and store it in the `release` environment |
| `MANAGER_R2_S3_ENDPOINT` | R2 S3-compatible endpoint |
| `MANAGER_R2_PROMOTION_ACCESS_KEY_ID` | R2 write/read credential used only by the protected workflow |
| `MANAGER_R2_PROMOTION_SECRET_ACCESS_KEY` | R2 write/read secret used only by the protected workflow |
| `MANAGER_IHEP_S3_PROMOTION_ACCESS_KEY_ID` | IHEP write/read credential used only by the protected workflow |
| `MANAGER_IHEP_S3_PROMOTION_SECRET_ACCESS_KEY` | IHEP write/read secret used only by the protected workflow |

After creating the promotion credentials, delete (and preferably revoke/rotate)
`MANAGER_R2_ACCESS_KEY_ID`, `MANAGER_R2_SECRET_ACCESS_KEY`,
`MANAGER_IHEP_S3_ACCESS_KEY_ID`, and `MANAGER_IHEP_S3_SECRET_ACCESS_KEY` from the
repository and `release` environment. Historical workflow revisions reference
those exact names; leaving any of them available defeats old-run isolation.


### Optional signing secrets and release variables

See [`docs/code-signing-policy.md`](./code-signing-policy.md) and
[`docs/windows-signing.md`](./windows-signing.md#provider-plan).

| Name | What |
|---|---|
| `WINDOWS_SIGNING_PROVIDER` (repo **variable**) | `esigner` (recommended) / `certum` (fallback) / `local-pfx` (testing) / unset (default, unsigned) |
| `ESIGNER_USERNAME` / `ESIGNER_PASSWORD` / `ESIGNER_TOTP_SECRET` | SSL.com eSigner account credentials (provider=`esigner`) |
| `CERTUM_USERNAME` / `CERTUM_TOTP_SECRET` | Certum SimplySign credentials (provider=`certum`) |
| `CERTUM_ACTION_AUDITED` (repo **variable**) | must be `true` before provider=`certum` will run |
| `WINDOWS_CERTIFICATE` / `WINDOWS_CERTIFICATE_PASSWORD` | base64 PFX + password (provider=`local-pfx` only; legacy scaffold, not for production) |
| `AUTHENTICODE_REQUIRED` (repo **variable**) | `true` → fail release when a PE is not `Valid` or lacks an RFC3161 timestamp |
| `WINDOWS_TIMESTAMP_URL` (repo **variable**) | optional RFC3161 timestamp URL override |
| `MANAGER_R2_BUCKET` (repo **variable**) | R2 bucket; defaults to `codex-app-manager` |
| `MANAGER_IHEP_S3_ENDPOINT` (`release` environment **variable**) | IHEP S3-compatible endpoint |
| `MANAGER_IHEP_S3_BUCKET` (`release` environment **variable**) | IHEP bucket |
| `MANAGER_IHEP_S3_REGION` (`release` environment **variable**) | IHEP region; defaults to `auto` when empty |
| `MANAGER_IHEP_S3_PREFIX` (`release` environment **variable**) | optional object-key prefix for IHEP |

Export your local .p12 / .p8 / .pfx to base64 with `base64 -i file -o -`.

> Before enabling promotion, seed both S3-compatible endpoints with a valid
> `latest.json` baseline. R2 must enforce conditional `PutObject` requests
> (`If-Match` / `If-None-Match`) and preserve custom user metadata through
> `HeadObject`. IHEP must preserve metadata and support ordinary read/write, but
> it is explicitly allowed to ignore conditional headers because the workflow
> uses it only as the serialized unconditional follower. Promotion fails closed
> if either baseline is absent.
