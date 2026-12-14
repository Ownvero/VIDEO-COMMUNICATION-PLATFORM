# Private recording uploads and storage upgrades

## Before recording

**Upload to this server while recording** is off by default. It requires a publishing session, secure browser storage and Web Locks. It is available for combined takes. Separate tracks stay local. Recordings still go into the local journal first. The server can resume an interrupted upload at its last confirmed byte and compare the finished take with the local journal. Keep the browser profile and its local recording until Share has finished. The private copy has no player, download or download-based recovery route.

A user who changes accounts must return to the original account to resume or delete its private upload. Reloading the recorder can retry an interrupted transfer. Older browser queues without an account identifier never send automatically. Use the local recording to share again if the private copy has expired or cannot be validated.

## Server behaviour

- Keep one service writer on the data volume. The existing origin, session and write-header protections apply. Only the originating workspace and actor with a publisher or owner role can access staging. Owners cannot open another actor’s private upload. Account names are stable identifiers. Avoid reassigning names to different people.
- Every staging request includes `Staging-Owner` set to the exact `workspace/actor` pair returned by `GET /api/session`. Local single-user mode returns `local/local`. The header is also checked on `POST /api/uploads` when supplied. A mismatch returns HTTP 403.
- `POST /api/staging` accepts a WebM or MP4 MIME type. An optional `Idempotency-Key` of 12 to 128 base64url characters recovers a lost response for the same active recording and account.
- `PATCH /api/staging/{id}` accepts 1 byte to 4 MiB of octet-stream data with `Upload-Offset`. The browser sends `Upload-Checksum` as `sha256` followed by a space and a Base64 digest. The cursor advances after file sync and database commit. `GET` returns only the ID, offset and seal state. On HTTP 409 compare offsets before retrying. `DELETE` discards the recording.
- `POST /api/staging/{id}/seal` accepts a byte size and a lowercase hexadecimal digest. Compute the SHA-256 of each consecutive 4 MiB block, then SHA-256 of the concatenated binary hashes. Check the final short block too.
- `POST /api/staging/{id}/publish` accepts the normal publication metadata and a `source` object with `skip` (0 to 65,536 original bytes), `head` (Base64 replacement of up to 262,144 bytes) and `digest` (final file). Adoption verifies the original and final digests and persists part checksums in the same transaction as the new upload. A matching retry returns the original upload. **There is still no link.** The usual upload completion request, synchronous or queued, runs container and part checks before granting access.
- The 20 GiB file limit, workspace quota and disk reserve cover private recordings. Publication temporarily needs disk space for both the journal and the completed file. Quota counts the adopted file once. Unfinished private recordings expire after seven days without an acknowledged write or seal, checked hourly and at startup. Filesystem deletion errors are retried.
- Protect the data directory and its backups with disk encryption and restricted access. The local journal and pending uploads are plaintext even when the live S3 encryption option is enabled. Offline snapshots include private journals. See [object storage](object-storage.md) for encrypted backups and PostgreSQL recovery.

## Upgrading from the single-object S3 preview

Skip this section for disk-only installations and existing deployments using `MEDIA_S3_FILE`. The consolidated service uses one path for signed S3 requests, range playback, optional authenticated encryption, recovery and revocation. It keeps complete uploads locally until publication. The preview's smaller multipart spool is no longer used. Size the volume accordingly. HTTP 503 before the first media bytes indicates that the remote read or authentication failed. A failure later in playback ends that response.

The W4 preview stored completed recordings as individual objects and tracked them in `media_objects`. Startup refuses unresolved records or old S3 environment variables. The offline importer reads the original bucket, preserves old tables and links, and brings the files into local media storage. Future publications can independently use `MEDIA_S3_FILE`.

1. On the preview build finish pending multipart uploads and deferred object deletions. Keep the original service stopped during the copy. Preserve the database, volume and bucket together as a rollback point. Restore an **isolated copy** of the data directory and catalogue. For PostgreSQL set `POSTGRES_URL_FILE` to the restored database only. For SQLite unset both PostgreSQL options.
2. Keep the source bucket private and unchanged. Put read-only credentials for the original endpoint and bucket in a protected JSON file using the fields in [object storage](object-storage.md). Set `LEGACY_CREDENTIALS` to its path and `COPY` to the restored data directory. The target must support hard links on the same filesystem and have space for all source files plus the configured reserve.
3. From the extracted service package or checkout run the preflight command. It opens the copied catalogue and initialises the import tracking table. It checks object sizes, strong ETags and free space. Review the recording count and byte total before copying.

   ```sh
   node tools/import-media.mjs "$COPY" --legacy-s3-file "$LEGACY_CREDENTIALS"
   node tools/import-media.mjs "$COPY" --legacy-s3-file "$LEGACY_CREDENTIALS" --apply
   ```

4. The importer checks the ETag on every signed range, validates the media container and compares SHA-256 with the local file. It never overwrites conflicting files. Rerunning the second command skips completed entries. The preview has no trusted historical SHA-256. Compare with an independent backup if older corruption is suspected.
5. Remove `MEDIA_STORAGE` and the old `MEDIA_S3_*` settings from the new service. Configure the current `MEDIA_S3_FILE` if wanted. Start against the restored copy, verify existing links and access controls and take an encrypted backup. Old objects remain in the original bucket. Keep it isolated and apply the organisation’s retention and erasure policy, including to rollback copies. Revoking an imported link deletes the new service’s copy.

## Reproducing the storage checks

In a Linux source checkout set `TEST_RCLONE` to the absolute path of a trusted rclone executable. Run `node --test --test-concurrency=1 tests/staging.mjs tests/server.mjs tests/server-recovery.mjs tests/s3.mjs`. Run `node scripts/verify-media-upgrade.mjs` with the preserved preview history available locally to test the actual old writer and a copied SQLite catalogue. The Docker test in `scripts/verify-stack.mjs` additionally checks cold restore of a PostgreSQL catalogue, encrypted S3 objects, a queued publication and a private recording in progress. These checks use disposable local services. Repeat the restore drill on the deployment’s real volumes, proxy, object store and backup target before launch.
