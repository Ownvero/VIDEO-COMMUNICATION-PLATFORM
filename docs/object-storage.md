# Encrypted backups to disk or S3-compatible storage

The live service serves recordings from its media volume. These adapters protect a **stopped service's** media, pending uploads and matching catalogue. The backup excludes service credentials, browser projects and native app libraries. Back those up separately. A bucket does not replace the working disk.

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
