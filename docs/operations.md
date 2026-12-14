# Operating the publishing service

The browser keeps source projects in its own storage. This service stores files that a publisher explicitly sends, plus the associated access settings, captions, reviews and audit events. The browser handles encoding. The optional [local speech service](transcription.md) accepts edited audio only on a direct loopback connection when the operator configures a CLI and model. Public instances refuse speech requests. See [the publishing API](api.md) for request examples and limits.

## Local installation

Use Node 22.23.4 and npm 10.9.9, the versions used for local checks. From the repository root run the following commands.

```sh
npm ci
npm run build
npm start
```

Open [the local studio](http://127.0.0.1:4173/). Use the same browser profile and hostname each time to keep access to the same local projects. A different hostname is a different browser origin. The local publishing service listens on 127.0.0.1. Links work only on that machine. Anyone who can run local requests can manage this instance unless you set credentials. On shared computers configure publishing keys even on loopback and use separate OS and browser profiles. Keep the data directory private and off any web server's static root.

## Small self-hosted deployment

Plan for at least one CPU core, 1 GiB RAM for the service and local storage for all pending files, published files, metadata and backup staging. This is a starting estimate for light use. Size any reverse proxy and PostgreSQL service separately. Concurrent password checks alone can use about 256 MiB. Limit simultaneous connections and requests at the proxy. Use a single service process and a single durable local filesystem. In-process sessions, per-upload locks and live stream cancellation do not coordinate across replicas. The service takes an exclusive SQLite writer lock in `.writer.sqlite` on the local volume for both database backends. Keep this file in place. The operating system releases the lock if the process dies. This guard requires working local filesystem locks and cannot detect two different volumes pointing at one PostgreSQL database or bucket.

1. Reserve a dedicated HTTPS origin, for example `https://video.example.org`. Do not share its origin with another application.
2. Create a file outside the checkout and data directory for operator credentials. The following example writes a new file exclusively and avoids printing the key. Keep the resulting file in protected storage. Transfer each key only to its assigned person through an approved secure channel.

```sh
export PUBLIC_ORIGIN=https://video.example.org
export WORKSPACES_FILE=/private/path/ownvero-accounts.json
node --input-type=module <<'JS'
import { writeFileSync } from 'node:fs'
import { randomBytes } from 'node:crypto'
const entries = [['studio','admin','owner'], ['studio','creator','publisher'], ['studio','editorial','reviewer']]
const accounts = entries.map(([workspace, actor, role]) =>
  ({ workspace, actor, role, key: randomBytes(32).toString('base64url') }))
writeFileSync(process.env.WORKSPACES_FILE, JSON.stringify(accounts), {flag:'wx',mode:0o600})
JS
```

3. Use one of the following installation methods.
   - With a local TLS proxy and Node on the same machine, run `npm start` with these exported values. Keep the listener on loopback.
   - With Docker Compose, grant only the service account (container UID 1000) read access to the mounted secret. On Linux, file-backed secrets may retain host permissions. Then run `docker compose config --quiet` and `docker compose up -d --build`. The supplied Compose file mounts [a file secret](https://docs.docker.com/compose/how-tos/use-secrets/), runs as the image's node user, keeps media in the recordings volume and publishes port 4173 only on host loopback. The image uses a pinned Node manifest. The build recipe relies on separately provided operating system packages. Review base-image licenses before distributing a built image. Review and refresh the image digest for upgrades. With Docker Compose 2.24.4 or newer, run `node scripts/verify-compose.mjs` from the repository root for a disposable loopback deployment with its own fresh volume and generated credentials. To test a trusted image already built locally, set `OWNVERO_TEST_IMAGE` to its tag before running the command.
4. Terminate TLS at a trusted reverse proxy. It must preserve the external Host header, allow PATCH, forward Range and cookies and allow request bodies of at least 4 MiB. Disable caching, buffering of media and access logging for link paths, request bodies and headers that contain credentials. Reject unexpected virtual hosts. Keep port 4173 private. A direct Internet connection to the app port would bypass TLS. The app validates the configured origin and host but speaks HTTP to the proxy. Write limits for signed-in users apply to their workspace and actor. Anonymous traffic and invalid login attempts share each proxy’s peer limit.
5. Check `GET /healthz` through the public origin and expect `{"ok":true}`. This tests process and database availability. Also test a complete upload, denied anonymous publishing, password unlock, seeking and revocation before onboarding users.

For a Caddy proxy on the host, a minimal site block follows. Set DNS and your own host name first.

```caddyfile
video.example.org {
    reverse_proxy 127.0.0.1:4173
}
```

### Build behind a private certificate authority

For an HTTPS proxy using a private CA, mount its trusted certificate as an optional BuildKit secret. The npm installation step keeps strict TLS verification enabled. The additional CA stays out of the published image.

```sh
docker build --secret id=npm_ca,src="$TRUSTED_PROXY_CA" --tag ownvero-local:tested .
OWNVERO_TEST_IMAGE=ownvero-local:tested node scripts/verify-compose.mjs
```

Use the tested image by setting `image: ownvero-local:tested` on the Compose service and adding `--no-build --pull never` to `docker compose up`. If PostgreSQL or S3 uses a private CA at runtime, mount the corresponding trust file separately and configure `NODE_EXTRA_CA_CERTS` for the service.

### Credentials, privacy and limits

| Variable | Effect |
| --- | --- |
| HOST, PORT | Defaults to 127.0.0.1 and 4173. An external bind requires HTTPS origin and credentials. |
| PUBLIC_ORIGIN | Exact external HTTPS origin with no path or trailing slash. The app sets Secure cookies in this mode. |
| WORKSPACES_FILE | Array of records with workspace, actor, role and a unique high-entropy key. Names accept 1–64 alphanumeric characters, hyphens or underscores. |
| PUBLISH_KEY | Alternative to the file for one owner of the default workspace. Use at least 32 random characters. Prefer a file secret. |
| DATA_DIR | Defaults to data relative to working directory. Compose uses /data. Local media and pending uploads live in media/ under this directory. |
| MEDIA_S3_FILE | Optional private JSON file for [live S3-compatible storage](object-storage.md#serve-published-recordings-from-s3). The service still requires writable local staging. |
| POSTGRES_URL_FILE or POSTGRES_URL | Optional PostgreSQL connection string. Defaults to local catalog.sqlite when both are unset. |
| QUOTA_BYTES | Per-workspace limit for the sum of declared media sizes. Defaults to 50 GiB. Separate from physical free space and metadata usage. |
| RESERVE_BYTES | Free space to preserve on the media volume. Defaults to 128 MiB. Upload admission accounts for all unfinished media in all workspaces. The service checks free space again before each chunk. |
| RETENTION_DAYS | Positive number of days to cap the lifetime of new publications. Zero honours publisher expiry, including unlimited. Existing shares keep their original expiry. |
| PUBLICATION_WORKER | Set to 0 to pause background publication. The default is 1. |
| COUNT_VIEWS | Set to 0 to stop counting metadata opens, playback starts and finishes, and action clicks. Existing counts remain. No unique visitor tracking. |

Give each person a stable, unique actor name within their workspace. An owner manages all that workspace's links. A publisher manages only their actor's links. Use a reviewer key for teammates who need to watch and discuss workspace videos without rights to upload, edit, audit or transcribe. If reverting to a version without this role, remove reviewer entries before starting that version. Rotating a key while preserving workspace and actor preserves ownership. Do not reuse an actor for a different person. For an existing unkeyed local installation, add an owner in workspace `local` to retain management access to earlier links. The one-key mode selects a different workspace. Remove or rotate the affected key and restart the process to invalidate grants. Sessions and per-link grants last at most 12 hours and are lost at restart. These are operator-managed accounts. No SSO, invitation or account recovery service is included.

Only videos explicitly published as public appear at `/public` or allow the script-free `/embed/{token}` iframe. Workspace-only links require a session for the publishing workspace. See [audience settings](api.md#who-can-watch). Unlisted links are bearer credentials. Password locks apply even to a managing session opening the viewer. Passwords use [scrypt parameters recommended by OWASP](https://cheatsheetseries.owasp.org/cheatsheets/Password_Storage_Cheat_Sheet.html#scrypt) with individual random salts. The browser sends [custom write headers](https://cheatsheetseries.owasp.org/cheatsheets/Cross-Site_Request_Forgery_Prevention_Cheat_Sheet.html#employing-custom-request-headers-for-ajaxapi) and requests from foreign origins are rejected. API responses disable caching. Scripts are restricted to the same origin. Inline styles support preview, waveform and timeline controls. Unprotected local storage and database copies expose media, metadata and unlisted tokens. Use the [S3 media encryption option](object-storage.md#encrypt-live-s3-media) and encrypted snapshots with separate keys. Apply encrypted volumes, restricted service accounts and your own backup access policies.

The service checks container boundaries and signatures for MP4 and WebM, including [EBML variable-width elements](https://www.rfc-editor.org/rfc/rfc8794.html). It expects a WebM segment with tracks before the first cluster in the first 256 KiB, or up to 32,768 MP4 top-level boxes beginning with ftyp and including moov and mdat. Some playable variants may be rejected. No decoder or antivirus runs on the server. These checks cannot establish codec safety or playability. Keep publishing limited to trusted users. See [OWASP upload guidance](https://cheatsheetseries.owasp.org/cheatsheets/File_Upload_Cheat_Sheet.html). No independent security, compliance or adversarial review has been completed.

### PostgreSQL option

For team deployments prepare a dedicated empty database owned by a dedicated non-superuser, with access to create tables in its own schema. Install optional dependencies. The pinned [postgres driver](https://github.com/porsager/postgres/blob/v4.3.0/UNLICENSE) is distributed under the Unlicense. Put a URL such as `postgresql://ownvero:ENCODED_PASSWORD@db.example.org:5432/ownvero?sslmode=verify-full` in a protected file. Set POSTGRES_URL_FILE to its absolute path. Use percent-encoded credentials. Remote TCP requires verified TLS. For a private CA configure NODE_EXTRA_CA_CERTS. A local development instance may use `sslmode=disable` on loopback or `postgresql://user@localhost/ownvero?host=/private/socket-directory` for a Unix socket.

To use a separate TLS-enabled database with Compose, add this override as compose.pg.yaml, then include `-f compose.yaml -f compose.pg.yaml` in each Compose command.

```yaml
services:
  ownvero:
    environment:
      POSTGRES_URL_FILE: /run/secrets/database
    secrets:
      - database
secrets:
  database:
    file: "${POSTGRES_URL_FILE:?Provide an absolute path to the database credential file}"
```

Local verification used PostgreSQL 18.7 over a private Unix socket. It included a `pg_dump` and `pg_restore` to a new database, with a separate copy of the media directory. The restored service returned the original video bytes and comment. Remote TLS deployment remains unverified.

Changing the backend selects a different catalogue. It does not migrate SQLite records to PostgreSQL. Use a separate data directory for a new installation. PostgreSQL still needs the matching local media volume and one app instance. The service creates schema version 1 transactionally on first start. For development, `OWNVERO_TEST_POSTGRES` may point to a disposable PostgreSQL administration database with permission to create temporary databases. Then `node --test tests/server.mjs` runs the same integration suite there. It creates and drops a uniquely named database per test. Keep this variable unset on live installations.

## Backup, recovery and maintenance

- Stop the app cleanly before taking a matching backup of the entire data directory, including any SQLite sidecar files, and service configuration. Preserve access controls. With Compose, stop the service and copy /data out of the stopped container using `docker compose cp ownvero:/data/. "$BACKUP_DIR"` into a new, empty backup directory. Keep credentials separate.
- For PostgreSQL also take [a custom-format dump](https://www.postgresql.org/docs/18/backup-dump.html) while the app is stopped. Use an authorized service profile or password file. For example run `pg_dump --format=custom --file="$BACKUP_DIR/database.dump" ownvero`. Record release commit, database version and SHA-256 checksums. Encrypt backups and apply a retention schedule. If the service uses a live bucket, include its contents in the [matching backup](object-storage.md#back-up-a-stopped-service). A volume copy alone omits remote videos.
- Restore to an isolated location. Verify checksums, restore the matching application version, copy the data tree to a fresh writable volume and restore any PostgreSQL dump into a fresh empty database with `pg_restore --exit-on-error --no-owner --dbname=ownvero_restored "$BACKUP_DIR/database.dump"`. Reapply owner-only permissions on files. Test health, workspace membership, private media, range reads and revocations before switching traffic. A historical backup can revive revoked links. Reapply deletions and key rotations before resuming public access.
- Back up before upgrading. Stop the old service, retain its exact image or source and lockfile, deploy the replacement, then run the same smoke checks. Unexpected schema versions stop startup. For rollback use both the matching old build and pre-upgrade backup. Check for newer writes before replacing data. Never run old and new processes simultaneously on one volume.
- Expired links deny new requests immediately. Startup and hourly maintenance remove expired uploads, pending uploads idle for seven days and audit entries older than 90 days. Revocation removes metadata and comments transactionally and queues the file for deletion. Failed local and remote deletion retries run during maintenance. Investigate storage warnings and available disk space. Deleting active data cannot retract prior downloads or backups. Local browser projects have their own lifecycle. Back them up separately.

## Recovery measurement

On an Apple M2 with 8 GiB RAM, macOS 27.2.1 and Node 22.23.4, five consecutive local SQLite runs of `node --test tests/server-recovery.mjs` produced the following results. This test uses loopback, 4 MiB chunks and a 16 MiB deterministic file containing a tiny Chrome MP4 plus a free-space box. It kills the server after 8 MiB, checks the recovered cursor, uploads the remainder and verifies SHA-256 before and after a cold backup restore.

| Measured interval | Median | Range |
| --- | ---: | ---: |
| Spawn process to health response | 70 ms | 67–71 ms |
| First 8 MiB uploaded | 42 ms | 38–57 ms |
| Restart to recovered cursor | 55 ms | 54–59 ms |
| Remaining 8 MiB and finalization | 42 ms | 42–71 ms |

These measurements cover the server on one host. They do not establish UI startup, capture latency, long-recording reliability, remote network throughput or concurrent load capacity.

## Optional evaluation downloads

By default the server offers no downloads of the application itself. To offer verified packages, place the files listed in SHA256SUMS and the checksum file together in a private, operator-managed directory. Set OWNVERO_DOWNLOAD_DIR to its absolute path and restart. For local testing after packaging, run the following in the source checkout.

```sh
OWNVERO_DOWNLOAD_DIR="$PWD/artifacts" npm start
```

Every file in this list becomes publicly accessible to anyone who can reach that server. Restrict the evaluation server to the intended audience and do not distribute an untrusted build. The server loads only approved filenames, checks hashes at startup and keeps these files in memory until restart. The 64 MiB cap applies per asset. A checksum mismatch stops startup. Protect the directory and checksum file together and use an independent signature to establish authenticity.

The routes are [Studio ZIP](http://127.0.0.1:4173/downloads/Ownvero-self-hosted.zip), [Chromium ZIP](http://127.0.0.1:4173/downloads/Ownvero-Chromium.zip), [Mac disk image](http://127.0.0.1:4173/downloads/Ownvero-macOS-universal.dmg) when supplied, [runtime inventory](http://127.0.0.1:4173/downloads/Ownvero-runtime.cdx.json) and [checksums](http://127.0.0.1:4173/downloads/SHA256SUMS). One optional `Ownvero-<version>-windows-x64-setup.exe` can be listed in the same checksum manifest, where the version is a stable release or release candidate such as `0.4.0-rc.3`. The service uses the exact filename under `/downloads/`. Substitute your configured origin if needed.

## Files above 4 GiB

The CLI, S3 uploader, project cutter and encrypted snapshot utility read bounded byte ranges with 64-bit file positions. Each read checks the open file's identity, byte count and change times. Keep input files unchanged until processing completes. A file modified during transfer requires a fresh upload. Use the CLI's `--job` option to tie a resumable staging key to a hash of all input bytes. Leave enough local storage for staging even when S3 serves the finished recordings.

To exercise the large backup path, run `TEST_LARGE_BACKUP=1 node --test tests/server-files.mjs` with at least 9 GiB of free temporary storage. The test writes a sparse file, encrypts a stopped SQLite snapshot, reads back and authenticates every block, restores into a fresh directory and checks a random marker beyond byte 4,294,967,296. This tests file handling independently of media decoding.

## Upload integrity and concurrent usage

Publishers can send `Upload-Checksum: sha256 BASE64` on each PATCH. Use standard padded Base64 of the SHA-256 digest of that part's bytes. The SDK and CLI include it automatically. The service rejects a mismatched part with HTTP 400 without advancing the offset. It records each accepted checksum in the same database transaction as its offset and rechecks staged bytes before publication, including after a restart. A changed part returns 409 on synchronous completion. Cancel the affected upload and start again. For backwards compatibility, clients omitting the header receive the original size and container checks. Use 4 MiB parts and at most 65,536 checksummed parts per upload.

One service process receives up to eight parts concurrently. A 503 response signals temporary saturation. Read back the upload offset and retry with backoff. On simultaneous writes to one upload, only the owner of the active write can advance the offset. Other attempts see 409. Signing out or changing accounts invalidates the earlier browser session. Requests still receiving a body must authenticate again before changing media or metadata.

## Durable publication

A staged upload stays private. After all bytes reach the server, a publisher can explicitly schedule publication in the service. This works independently of browser export, which still needs an open tab. Running a queue requires the same single service process and durable volume as synchronous publication.

```sh
node tools/ownvero.mjs publish demo.mp4 --duration 45 --job demo-take-1 --background --confirm-publish
node tools/ownvero.mjs publication UPLOAD_ID
```

For an already staged file, run `node tools/ownvero.mjs complete UPLOAD_ID --background --confirm-publish`. Keep the returned ID private. Use `OWNVERO_URL` and `OWNVERO_KEY` as in the [developer guide](developer.md). The HTTP equivalent is a POST to `/api/uploads/{id}/complete` with `Prefer: respond-async` and the normal publishing headers. A 202 response acknowledges the durable request. Poll the authenticated `Location` at `GET /api/uploads/{id}/publication` for the outcome. The Node SDK provides `queuePublication(id)` and `publication(id)`. Existing synchronous clients continue to receive a finished share.

| State | What to do |
| --- | --- |
| staged | Finish uploading and choose whether to publish. |
| queued or publishing | Poll until the link is ready. An owner or the original publisher may cancel an idle upload. If it is busy, poll again and revoke any resulting share. |
| retrying | Check disk, database and object storage availability. The next attempt is scheduled for `retryAt` in Unix milliseconds. |
| failed | Check `reason`. Replace damaged media, or restore service access and authorise a new attempt with the current publishing key. |
| published | The result includes the share token and expiry. Follow the configured audience and password policy. |

The database stores the approval fingerprint and retry deadline. A single worker revalidates the approving account, role and credential on restart and resumes from committed S3 parts. A key change, account removal or role change invalidates that approval. Logging out ends the session and leaves intentionally queued work in place. Failed media validation stops retries. Storage retries use exponential backoff from five seconds to five minutes, with at most ten attempts. The worker removes the queue row in the transaction that publishes the token. Unpublished jobs follow the seven-day abandoned upload policy.

Set `PUBLICATION_WORKER=0` to pause dispatch, including before bringing up a restored backup. Review the audit events `publication.queued`, `publication.failed` and `share.published`, reconcile pending work, revoked links and credential changes, and keep the instance isolated until the restore is approved. Restart with `PUBLICATION_WORKER=1` to resume processing.

## Test an upgrade and rollback

Use a trusted checkout of the candidate with its dependencies installed. To exercise the previous release, prepare a clean copy with its matching dependencies in a separate private path. The following drill uses disposable local data. It starts the old service, publishes a team-only video and review, verifies an encrypted cold snapshot, starts the new service on that data, checks the original link and revokes it. It then runs the old build on a fresh restore, proves the earlier link is live again, and reapplies revocation.

```sh
previous="$(mktemp -d)"
git archive e660df4fb74ba6c4cc3101d2984a171da86553be | tar -xf - -C "$previous"
(cd "$previous" && npm ci --ignore-scripts)
TEST_UPGRADE_FROM="$previous" node --test tests/server-recovery.mjs
```

To additionally run the PostgreSQL drill, set `OWNVERO_TEST_POSTGRES` to a **disposable** local administrator URL and `OWNVERO_TEST_POSTGRES_CONTAINER` to the exact PostgreSQL container serving that URL. The SQL user must be able to create test databases and run `pg_dump` and `pg_restore` over the container's local socket. The drill creates and drops only its own randomly named test databases. It restores the encrypted custom-format dump into an empty database and checks role boundaries, comments, link bytes and revocation. Neither drill measures recovery time for a production-sized library. Repeat on isolated copies of the actual deployment before upgrading.
