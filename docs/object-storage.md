# Object storage for live media and encrypted backups

By default the live service serves recordings from its media volume. An operator can instead keep newly published media in a private S3-compatible bucket, described in [the next section](#live-media-in-s3-compatible-storage). The [snapshot adapters](#before-the-first-backup) protect a **stopped service's** filesystem media, pending uploads and matching catalogue. The backup excludes service credentials, browser projects, native app libraries and objects already held in a live media bucket. Back those up separately.

## Live media in S3-compatible storage

Set `MEDIA_STORAGE=s3` to store recordings completed after the change in a bucket. The filesystem remains the default. Recordings published earlier stay on the media volume and keep working. The Node process remains the only path to the bytes. It proxies each ranged viewer request to the store, so link expiry, passwords, revocation and the download setting apply exactly as before. No bucket URL, presigned URL or credential is sent to a browser.

| Variable | Value |
|---|---|
| MEDIA_STORAGE | `filesystem` (default) or `s3`. Any `MEDIA_S3_*` variable without `s3` stops startup. |
| MEDIA_S3_ENDPOINT | Exact HTTPS origin with no path, query or credentials. Numeric loopback HTTP is accepted only for isolated testing. Redirects fail. |
| MEDIA_S3_BUCKET | Pre-existing private bucket, 3–63 lowercase letters, digits and internal hyphens. Use a bucket separate from snapshots. |
| MEDIA_S3_REGION | Signing region. Defaults to us-east-1. |
| MEDIA_S3_ACCESS_KEY | Dedicated access key ID for this service. |
| MEDIA_S3_SECRET_KEY_FILE or MEDIA_S3_SECRET_KEY | Secret key. Prefer the file form with a protected file secret. Choose one. |
| MEDIA_S3_SESSION_TOKEN | Required with temporary credentials. These expire, so prefer a long-lived dedicated key rotated by the operator. |
| MEDIA_S3_PREFIX | Object key prefix. Defaults to `ownvero/media`. Letters, digits, `_`, `-` and `/` only. |

The service uses path-style [CreateMultipartUpload](https://docs.aws.amazon.com/AmazonS3/latest/API/API_CreateMultipartUpload.html), [UploadPart](https://docs.aws.amazon.com/AmazonS3/latest/API/API_UploadPart.html), [CompleteMultipartUpload](https://docs.aws.amazon.com/AmazonS3/latest/API/API_CompleteMultipartUpload.html), [AbortMultipartUpload](https://docs.aws.amazon.com/AmazonS3/latest/API/API_AbortMultipartUpload.html), PutObject, ranged GetObject, HeadObject and DeleteObject, each signed with Signature Version 4 and a SHA-256 payload hash. On AWS this needs `s3:PutObject`, `s3:GetObject`, `s3:DeleteObject` and `s3:AbortMultipartUpload` on `arn:aws:s3:::BUCKET/ownvero/media/*` only. No list or bucket-level permission is needed.

### How uploads map to objects

The [upload contract](api.md#upload-recover-and-publish) is unchanged. Clients still send 1 byte to 4 MiB per PATCH, resume from the server cursor and complete idempotently. The service writes each chunk to a local spool file before acknowledging it. When 8 MiB are spooled, the next chunk first sends them to the store as one multipart part. The catalogue records the part number and ETag only after the store acknowledges it. If the service stops between those two steps, the same part number is sent again and replaces the earlier copy. If the store is unreachable at that moment, the chunk is refused with 503 and the cursor does not move. Clients retry after reading the offset.

Completion sends the remaining spool, assembles the object, checks its size with HEAD and runs the same container checks as for local files through cached ranged reads. Only then does the upload receive a token. Repeating completion after a lost response returns the same link, including when the store reports that the multipart upload no longer exists because it already completed. Uploads of 8 MiB or less use a single PutObject at completion.

Each concurrent upload needs up to 12 MiB of local spool space on the data volume. `RESERVE_BYTES` and the free-space checks apply to that spool rather than the whole declared size. Quotas still count declared sizes.

Revocation, cancellation and retention deletion queue the object for deletion. The service aborts any unfinished multipart upload, deletes the object and removes its spool. A failed deletion stays queued and retries at startup and hourly, as for local files.

### Bucket privacy and threat notes

- **Keep the bucket private.** Enable the provider's public access block, set no bucket policy granting anonymous or cross-account reads, use no public ACLs and configure no CORS rules. Object keys contain the random upload ID, not the share token, but a key is not a credential. Anyone with bucket read access can read every published recording, including password-protected and expired ones awaiting deletion.
- **Credentials.** The secret key is held only in the process and never written to responses, the catalogue or logs. Storage failures log `Object storage request failed:` followed by an HTTP status or `no response`, and return 503 with a generic message. Restrict access to the process environment, the secret file and `/proc` on the host. Rotate the key by updating the file and restarting.
- **Transport.** Use an HTTPS endpoint with a publicly trusted or explicitly configured CA (`NODE_EXTRA_CA_CERTS`). Plain HTTP is refused except on a numeric loopback address.
- **Deletion and retention.** Versioned buckets keep noncurrent versions after DeleteObject, so revoked media remains recoverable from the bucket. Either leave versioning off or add a short noncurrent-version expiration rule, and account for provider backups and replicas. Add a lifecycle rule that aborts incomplete multipart uploads after 7 days. A service crash after starting a multipart upload but before recording its ID can otherwise leave parts behind.
- **Encryption at rest.** Enable default server-side encryption on the bucket. The service does not encrypt live objects itself. Snapshots remain client-side encrypted.
- **Viewer bandwidth.** All viewer traffic passes through the service and then the store. Size network capacity for twice the playback bandwidth. A CDN or presigned URLs would need separate expiry and revocation design and are not implemented.
- **Restore.** A filesystem snapshot or a restored catalogue does not include live objects, in-flight spools or [staged recordings](api.md#staging-while-recording). Back up the bucket with provider tools. A restored catalogue can reference objects that were deleted after the snapshot. Pending uploads whose spool is missing must be restarted.
- **Switching back.** Recordings stored in the bucket return 503 if `MEDIA_STORAGE` is unset later. Media already on disk is not moved to the bucket automatically.

### Compose

Add an override such as `compose.s3.yaml` and include `-f compose.yaml -f compose.s3.yaml` in each Compose command.

```yaml
services:
  ownvero:
    environment:
      MEDIA_STORAGE: s3
      MEDIA_S3_ENDPOINT: https://s3.example.org
      MEDIA_S3_BUCKET: ownvero-media
      MEDIA_S3_REGION: eu-west-1
      MEDIA_S3_ACCESS_KEY: "${MEDIA_S3_ACCESS_KEY:?Set the media storage access key ID}"
      MEDIA_S3_SECRET_KEY_FILE: /run/secrets/media_s3
    secrets:
      - media_s3
secrets:
  media_s3:
    file: "${MEDIA_S3_SECRET_FILE:?Provide an absolute path to the media storage secret}"
```

### Verification

`node --test tests/s3-media.mjs` always checks configuration rules and that secrets stay out of the configuration object. Set `TEST_MINIO` to the absolute path of a trusted [MinIO](https://github.com/minio/minio) server executable to add a loopback integration test. It starts MinIO with random credentials and an Ownvero child process and then performs these steps.

1. Upload 12 MiB of a 20 MiB MP4 in 4 MiB chunks and kill the service with SIGKILL.
2. Restart, check the recovered cursor and continue. Stop MinIO before a part flush and check for 503 with an unchanged cursor, then restart MinIO and finish.
3. Complete twice and compare the token. Check the object size and that no spool remains. Check that anonymous bucket reads return 403.
4. Compare the SHA-256 of a full download and exact bytes for ranges at the start, across the first part boundary, a suffix range and an open-ended range. Check 416 for an unsatisfiable range. Restart the service and repeat.
5. Publish a staged WebM and compare bytes. Check that an invalid container returns 415 and its cancellation deletes the object. Cancel a pending multipart upload and check that its multipart ID is gone from MinIO.
6. Revoke the link and check that the object is deleted and the media URL returns 404. Search the captured service output for the access key and secret.

On 14 December 2026 this passed on Linux x86_64 with Node 22.23.5 against MinIO built from source with Go 1.24.7, module version `v0.0.0-20260212201848-7aac2a2c5b7c`. It also passed with `OWNVERO_TEST_POSTGRES` pointing to a PostgreSQL 18.7 container. The same transport was checked manually for multipart completion, repeated completion, abort and wrong-key 403 responses. No cloud provider, TLS endpoint, temporary credential, versioned bucket or lifecycle rule was tested.

## Before the first backup

1. Generate a random 32-byte key once. Keep it outside both the service and the backup destination. Retain a separate recovery copy. Losing the key makes every associated snapshot unrecoverable. The command below creates a new private file without printing the key or replacing an existing file. Pick a protected location and use appropriate ACLs on Windows.
2. Supply the 64 hexadecimal characters as `OWNVERO_BACKUP_KEY` using protected secret injection. Keep a record of which key applies to each snapshot. Restrict access to the process environment and disable shell tracing.
3. Stop all writers and preserve the live data directory. [SQLite warns against copying an active database](https://sqlite.org/howtocorrupt.html#backup_or_restore_while_a_transaction_is_active). If SQLite sidecars remain, retain them, recover with the matching app and stop cleanly before retrying. Never manually discard a journal. Back up only a trusted directory containing ordinary files.

```sh
node --input-type=module <<'JS'
import { writeFileSync } from "node:fs"
import { randomBytes } from "node:crypto"
writeFileSync("/private/path/ownvero.key", randomBytes(32).toString("hex"), {flag:"wx", mode:0o600})
JS
```

## Create and verify

From the repository root, with Node 22.22 or newer and the key injected, select a destination outside the data directory. Save the returned JSON `id` as `SNAPSHOT_ID` alongside the release commit, database version and key reference. Run verification after each backup. It decrypts every object and checks file digests without writing a restore.

```sh
node tools/snapshot.mjs backup "$DATA_DIR" --vault "$VAULT_DIR"
node tools/snapshot.mjs verify "$SNAPSHOT_ID" --vault "$VAULT_DIR"
```

For PostgreSQL, create [a custom-format database dump](https://www.postgresql.org/docs/current/app-pgdump.html) while the app is stopped. Use `pg_dump --format=custom --file="$DUMP_PATH" ownvero` with a trusted service profile. Append `--pg-dump "$DUMP_PATH"` to the backup command. Protect the unencrypted dump. Ensure it corresponds to the exact media volume. The tool can validate the archive signature but cannot establish that relationship.

### Optional S3 target

Use a dedicated private bucket and endpoint that supports path-style [PutObject](https://docs.aws.amazon.com/AmazonS3/latest/API/API_PutObject.html), [GetObject](https://docs.aws.amazon.com/AmazonS3/latest/API/API_GetObject.html) and [Signature Version 4](https://docs.aws.amazon.com/IAM/latest/UserGuide/reference_sigv-create-signed-request.html). Grant only PutObject for backup and GetObject for verification or restore, scoped to `ownvero/v1/*`. Keep credential configuration exclusively under operator control. No user-specified URLs are accepted by the publishing API.

| Variable | Required value |
|---|---|
| OWNVERO_S3_ENDPOINT | Exact HTTPS origin with no trailing slash, credentials, query or path. Numeric loopback HTTP is accepted for isolated testing. Redirects fail. |
| OWNVERO_S3_BUCKET | Pre-existing bucket, 3–63 lowercase letters, digits and internal hyphens |
| OWNVERO_S3_REGION | Signing region, defaults to us-east-1 |
| OWNVERO_S3_ACCESS_KEY, OWNVERO_S3_SECRET_KEY | Dedicated service credentials |
| OWNVERO_S3_SESSION_TOKEN | Required when using temporary session credentials |

Review the destination and authority to send the backup before passing the confirmation flag. Use the same PostgreSQL option when applicable.

```sh
node tools/snapshot.mjs backup "$DATA_DIR" --s3 --confirm-upload
node tools/snapshot.mjs verify "$SNAPSHOT_ID" --s3
```

## Restore

```sh
node tools/snapshot.mjs restore "$SNAPSHOT_ID" "$NEW_DATA_DIR" --vault "$VAULT_DIR"
```

For a remote snapshot replace `--vault "$VAULT_DIR"` with `--s3`. Choose a fresh path on a private filesystem supporting hard links. Restored files are plaintext. The parent directory must exist and the destination itself must be absent. On failure a partial directory can remain. Keep it isolated and retry to a different new path.

For PostgreSQL, inspect the archive from a trusted source and use `pg_restore --exit-on-error --dbname="$NEW_DATABASE" "$NEW_DATA_DIR/catalog.dump"` with a newly created, empty, isolated database. Never execute a dump from an untrusted administrator. Configure the app to use the new database and media folder. For SQLite the recovered directory already contains both.

Start the matching app version with outbound and public access disabled. Verify health, media bytes, playback, workspace access and expiry. **An old snapshot can bring back revoked links and deleted recordings.** Reconcile deletions, revocations and policy changes before exposing the restored instance. Retain the old installation for rollback until the restore is accepted.

## Format and operational limits

The adapter derives a per-snapshot key via HKDF-SHA256 using a random 128-bit snapshot ID as salt. It encrypts each 16 MiB block and the manifest with [AES-256-GCM](https://nodejs.org/docs/latest-v22.x/api/crypto.html), a fresh 96-bit nonce and the object path as authenticated data. Restores verify each authentication tag and a SHA-256 digest per file. Object counts, sizes, timing and snapshot IDs remain visible to the storage operator.

The encrypted manifest is written last and its plaintext is limited to 16 MiB. Network requests time out after 120 seconds each. Start a fresh backup after a failed transfer. There is no incremental backup, automatic pruning or live S3 failover. Apply retention and recovery policies to complete and abandoned snapshots, including provider-side versions. Do a restore drill independently of checksum verification.

## Verification evidence

`node --test tests/s3.mjs` checks the local adapter, multi-block copies, tampering, wrong keys, input restrictions and a reopened SQLite server. Set `TEST_RCLONE` to an absolute path to a trusted [rclone executable](https://rclone.org/commands/rclone_serve_s3/) to include the optional loopback SigV4 round trip on macOS or Linux. This test starts a temporary service with disposable credentials and checks invalid signatures.

On Apple Silicon macOS on 12 December 2026 the optional test passed using rclone 1.76.1. A separate local PostgreSQL 18.7 check staged a sample MP4, stopped the service, backed up a custom dump and media, restored to an empty database and checked the original link and exact file bytes. No external bucket was contacted. Real-provider TLS, temporary access tokens, disaster recovery at scale and independent cryptographic review remain unverified.
