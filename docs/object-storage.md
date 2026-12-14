# Live object storage and encrypted backups

Before using a database from the alternate preview, read the [offline object migration instructions](rc3-staging.md). Preserve the original bucket, keys and service data until a test restore and byte comparison pass. The worker and browser share the same publication catalogue.

Studio keeps source recordings in the browser. By default the service saves explicitly published files to its local volume. Operators can keep new publications in a private S3-compatible bucket. Backup destinations are independent of the live service.

## Serve published recordings from S3

Use a dedicated private bucket without public access. Grant the service only `s3:GetObject`, `s3:PutObject` and `s3:DeleteObject` under `ownvero/live/v1/*`. Require path-style SigV4, conditional writes with `If-None-Match: *`, byte ranges with exact Content-Range and Content-Length, and read-after-write consistency. Use encrypted storage, a trusted operator and a separate account or bucket for backups. By default the service relies on the bucket’s encryption policy. For application-level media encryption, configure a separate key before the first remote publication. Retain older object versions only for as long as your deletion policy allows.

Place this JSON in a private file outside the source and data directories. Replace the example values, then set `MEDIA_S3_FILE` to its absolute path before starting the service.

```json
{
  "endpoint": "https://objects.example.org",
  "bucket": "video-production",
  "region": "us-east-1",
  "accessKey": "replace-with-access-key",
  "secretKey": "replace-with-secret-key"
}
```

Only an exact HTTPS origin is accepted in deployment. Numeric loopback HTTP is supported for private tests. Redirects fail. Supply `sessionToken` when using temporary credentials. Restart to rotate credentials before they expire. For Compose, save the following override as `compose.s3.yaml` and run `docker compose -f compose.yaml -f compose.s3.yaml up -d --build`. Include both files on subsequent Compose commands. Grant the mapped container UID read access to both secret files.

```yaml
services:
  ownvero:
    environment:
      MEDIA_S3_FILE: /run/secrets/media
    secrets:
      - media
secrets:
  media:
    file: "${MEDIA_S3_FILE:?Set the absolute path to your live S3 configuration}"
```

- Reserve local disk for the catalogue, complete uploads in progress, and older local publications. Existing links retain their storage location. The publishing API accepts resumable chunks on disk and validates the container before copying 4 MiB blocks to S3. No signed URLs or S3 keys go to clients.
- Each accepted block advances a durable cursor. A failed storage write returns HTTP 503 and does not publish a link. Retry completion with the same upload ID. When the link commits, the server removes the staging copy. Cleanup retries after a crash.
- Check an actual upload, byte-range seek and revocation after setup. The health endpoint covers the service and database only. The server authorizes each media request, then streams only the requested ranges. An interrupted bucket read requires retrying the request. An unavailable bucket has no automatic failover.
- Revocation immediately removes link access, stops active streams and queues deletion. Failed deletions retry at restart and hourly. Investigate warnings and access policy. Deletion cannot retract earlier downloads, backups or previous object versions.
- The catalogue binds remote recordings to the endpoint and bucket. Do not switch or disable storage while remote records or queued deletions remain. To move a SQLite instance, take the portable snapshot below, restore into a fresh installation and verify before switching traffic. Plan deletion of the old bucket independently.

## Encrypt live S3 media

Use a fresh, dedicated 32-byte random key in a file with owner-only permissions. Use the key generation procedure below with a **separate path and key** from your snapshot encryption key. Add `"encryptionKeyFile": "/run/secrets/live-media-key"` to the private `MEDIA_S3_FILE` JSON and mount the key at that absolute path. In Compose, add `live-media-key` to the service’s secrets list and define its source file alongside the existing `media` secret. Keep the key out of the checkout, image, database and backup vault. Save a protected independent recovery copy before enabling the feature.

The service derives a per-upload key using HKDF-SHA256 with the upload ID as salt. It encrypts each 64 KiB record with AES-256-GCM, a random 12-byte nonce, the object name, plaintext file size and record number as authenticated data, and a 16-byte tag. Range requests fetch only overlapping records. The service authenticates each full record before sending its requested bytes. Each full 4 MiB object gains 1,792 bytes. Sizes, object names and timing remain visible to storage operators.

The catalogue binds remote media to its endpoint, bucket, mode and key fingerprint. A changed, missing or malformed key prevents startup while bound rows remain. Only configure or rotate encryption on an empty remote catalogue. For SQLite use a portable backup and a **fresh restore** to move existing links to local storage first. Preserve the original bucket and key until recovery is verified. Existing restored local files stay on disk, and the new S3 configuration applies to new publications. PostgreSQL with active remote media requires the matching original key for a coordinated restore. There is no automatic in-place rekey. Losing an active key without a recoverable portable backup can permanently lose media.

The live key protects remote video bytes. Keep the staging volume, catalogue, local recordings, restored data and other metadata on encrypted storage. A compromised service process can read the live key. Independent cryptographic and access-control review is still required.

## Back up a stopped service

Protect pending uploads, published media and the matching catalogue. The backup excludes service credentials, browser projects and native app libraries. Back those up separately.

### Before the first backup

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

### Local media with SQLite or PostgreSQL

From the repository root, with Node 22.22 or newer and the key injected, select a destination outside the data directory. Save the returned JSON `id` as `SNAPSHOT_ID` alongside the release commit, database version and key reference. Run verification after each backup. It decrypts every object and checks file digests without writing a restore.

```sh
node tools/snapshot.mjs backup "$DATA_DIR" --vault "$VAULT_DIR"
node tools/snapshot.mjs verify "$SNAPSHOT_ID" --vault "$VAULT_DIR"
```

For PostgreSQL, create [a custom-format database dump](https://www.postgresql.org/docs/current/app-pgdump.html) while the app is stopped. Use `pg_dump --format=custom --file="$DUMP_PATH" ownvero` with a trusted service profile. Append `--pg-dump "$DUMP_PATH"` to the backup command. Protect the unencrypted dump. Ensure it corresponds to the exact media volume. The tool can validate the archive signature but cannot establish that relationship.

### Live S3 with SQLite

While stopped, run the same backup command with `--live-s3-file` and a file matching the live bucket with read-only access. If live encryption is enabled, include the absolute `encryptionKeyFile` path available to the backup process in that configuration. Supply sufficient space for a private temporary copy of the catalogue on a protected filesystem. For example, set `TMPDIR` to a directory on an encrypted disk. Never remove the `media/live-s3` marker to bypass the check.

```sh
node tools/snapshot.mjs backup "$DATA_DIR" --live-s3-file "$READ_ONLY_MEDIA_FILE" --vault "$VAULT_DIR"
node tools/snapshot.mjs verify "$SNAPSHOT_ID" --vault "$VAULT_DIR"
```

The snapshot tool streams remote media into the same encrypted archive as local files. It converts only the temporary database copy to use local files. Restore into an empty location with space for the full media library. Verify playback without bucket credentials. Re-enable a bucket for future publications when ready. Keep the old bucket isolated during rollback and reconcile deletions before reopening any service.

### Live S3 with PostgreSQL

Use a coordinated backup because `pg_dump` produces an opaque catalogue archive. The snapshot CLI refuses this combination to prevent a partial backup. With all writers stopped, retain a custom-format database dump, the full local data directory including staging and marker files, and a copy of the live bucket prefix. Use a protected directory for each new backup and encrypt it separately. A restricted backup identity needs read and listing access to the source prefix. With a configured [rclone S3 remote](https://rclone.org/s3/) named `live`, use the following commands to copy and check the bytes.

```sh
pg_dump --format=custom --file="$BACKUP_DIR/database.dump" ownvero
rclone copy "$DATA_DIR" "$BACKUP_DIR/data"
rclone copy "live:$BUCKET/ownvero/live/v1" "$BACKUP_DIR/objects"
rclone check --download "live:$BUCKET/ownvero/live/v1" "$BACKUP_DIR/objects"
```

For a restore drill use an isolated network with an empty bucket reachable under the original endpoint and bucket name. Keep the restored service away from production data. Restore the private data directory with owner-only permissions, use `pg_restore --exit-on-error --no-owner --dbname="$NEW_DATABASE" "$BACKUP_DIR/database.dump"`, copy the objects to the isolated bucket prefix, and run the byte check in reverse. Confirm playback, discussion, expiry, authorization and revocation before reopening. Never run two application processes against the same catalogue or bucket.

### Optional S3 backup destination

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

`node --test tests/s3.mjs` checks the local adapter, multi-block copies, tampering, wrong keys, input restrictions and a reopened SQLite server. Set `TEST_RCLONE` to an absolute path to a trusted [rclone executable](https://rclone.org/commands/rclone_serve_s3/) to include loopback SigV4 backup and live publication, storage failures, cross-object range reads, a portable restore and revocation on macOS or Linux. This test starts a temporary service with disposable credentials and checks invalid signatures.

On Apple Silicon macOS on 12 December 2026 the optional test passed using rclone 1.76.1. A separate local PostgreSQL 18.7 check staged a sample MP4, stopped the service, backed up a custom dump and media, restored to an empty database and checked the original link and exact file bytes. No external bucket was contacted. Real-provider TLS, temporary access tokens, disaster recovery at scale and independent cryptographic review remain unverified.
