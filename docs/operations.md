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

Plan for at least one CPU core, 1 GiB RAM for the service and local storage for all pending files, published files, recordings staged while recording, metadata and backup staging. With [S3-compatible media storage](object-storage.md#live-media-in-s3-compatible-storage), published files live in a bucket and the volume needs only metadata, staging and up to 12 MiB of spool per concurrent upload. This is a starting estimate for light use. Size any reverse proxy and PostgreSQL service separately. Concurrent password checks alone can use about 256 MiB. Limit simultaneous connections and requests at the proxy. Use a single service process and a single durable local filesystem. In-process sessions, per-upload locks and live stream cancellation do not coordinate across replicas.

1. Reserve a dedicated HTTPS origin, for example `https://video.example.org`. Do not share its origin with another application.
2. Create a file outside the checkout and data directory for operator credentials. The following example writes a new file exclusively and avoids printing the key. Keep the resulting file in protected storage. Transfer each key only to its assigned person through an approved secure channel.

```sh
export PUBLIC_ORIGIN=https://video.example.org
export WORKSPACES_FILE=/private/path/ownvero-accounts.json
node --input-type=module <<'JS'
import { writeFileSync } from 'node:fs'
import { randomBytes } from 'node:crypto'
const entries = [['studio','admin','owner'], ['studio','creator','publisher']]
const accounts = entries.map(([workspace, actor, role]) =>
  ({ workspace, actor, role, key: randomBytes(32).toString('base64url') }))
writeFileSync(process.env.WORKSPACES_FILE, JSON.stringify(accounts), {flag:'wx',mode:0o600})
JS
```

3. Use one of the following installation methods.
   - With a local TLS proxy and Node on the same machine, run `npm start` with these exported values. Keep the listener on loopback.
   - With Docker Compose, grant only the service account (container UID 1000) read access to the mounted secret. On Linux, file-backed secrets may retain host permissions. Then run `docker compose config --quiet` and `docker compose up -d --build`. The supplied Compose file mounts [a file secret](https://docs.docker.com/compose/how-tos/use-secrets/), runs as the image's node user, keeps media in the recordings volume and publishes port 4173 only on host loopback. The image uses a pinned Node manifest. The build recipe relies on separately provided operating system packages. Review base-image licenses before distributing a built image. Review and refresh the image digest for upgrades. Behind a TLS-intercepting proxy, supply its CA to the dependency install step as the optional BuildKit secret `build_ca`, for example with an override that adds `build: {secrets: [build_ca]}` and a top-level `build_ca` file secret. The secret is mounted only for `npm ci` and is not stored in the image. The Compose health check first runs 30 seconds after start, so `docker compose ps` reports `starting` until then.
4. Terminate TLS at a trusted reverse proxy. It must preserve the external Host header, allow PATCH, forward Range and cookies and allow request bodies of at least 4 MiB. Disable caching, buffering of media and access logging for link paths, request bodies and headers that contain credentials. Reject unexpected virtual hosts. Keep port 4173 private. A direct Internet connection to the app port would bypass TLS. The app validates the configured origin and host but speaks HTTP to the proxy. Per-peer application rate limits group users behind one proxy.
5. Check `GET /healthz` through the public origin and expect `{"ok":true}`. This tests process and database availability. Also test a complete upload, denied anonymous publishing, password unlock, seeking and revocation before onboarding users.

For a Caddy proxy on the host, a minimal site block follows. Set DNS and your own host name first.

```caddyfile
video.example.org {
    reverse_proxy 127.0.0.1:4173
}
```

### Credentials, privacy and limits

| Variable | Effect |
| --- | --- |
| HOST, PORT | Defaults to 127.0.0.1 and 4173. An external bind requires HTTPS origin and credentials. |
| PUBLIC_ORIGIN | Exact external HTTPS origin with no path or trailing slash. The app sets Secure cookies in this mode. |
| WORKSPACES_FILE | Array of records with workspace, actor, role and a unique high-entropy key. Names accept 1–64 alphanumeric characters, hyphens or underscores. |
| PUBLISH_KEY | Alternative to the file for one owner of the default workspace. Use at least 32 random characters. Prefer a file secret. |
| DATA_DIR | Defaults to data relative to working directory. Compose uses /data. Media lives in media/ under this directory. |
| POSTGRES_URL_FILE or POSTGRES_URL | Optional PostgreSQL connection string. Defaults to local catalog.sqlite when both are unset. |
| QUOTA_BYTES | Per-workspace limit for the sum of declared media sizes. Defaults to 50 GiB. Separate from physical free space and metadata usage. |
| RESERVE_BYTES | Free space to preserve on the media volume. Defaults to 128 MiB. Checked at upload creation and before each chunk. |
| RETENTION_DAYS | Positive number of days to cap the lifetime of new publications. Zero honours publisher expiry, including unlimited. Existing shares keep their original expiry. |
| COUNT_VIEWS | Set to 0 to stop incrementing the aggregate count of successful metadata reads. Existing counts remain. No unique visitor or completion tracking. |
| MEDIA_STORAGE | `filesystem` (default) or `s3`. With `s3`, set the `MEDIA_S3_*` variables in [object storage](object-storage.md#live-media-in-s3-compatible-storage). Earlier recordings stay on disk. |

Give each person a stable, unique actor name within their workspace. An owner manages all that workspace's links. A publisher manages only their actor's links. Rotating a key while preserving workspace and actor preserves ownership. Do not reuse an actor for a different person. For an existing unkeyed local installation, add an owner in workspace `local` to retain management access to earlier links. The one-key mode selects a different workspace. Remove or rotate the affected key and restart the process to invalidate grants. Sessions and per-link grants last at most 12 hours and are lost at restart. These are operator-managed accounts. No SSO, invitation or account recovery service is included.

Unlisted links are bearer credentials. Password locks apply even to a managing session opening the viewer. Passwords use [scrypt parameters recommended by OWASP](https://cheatsheetseries.owasp.org/cheatsheets/Password_Storage_Cheat_Sheet.html#scrypt) with individual random salts. The browser sends [custom write headers](https://cheatsheetseries.owasp.org/cheatsheets/Cross-Site_Request_Forgery_Prevention_Cheat_Sheet.html#employing-custom-request-headers-for-ajaxapi) and requests from foreign origins are rejected. API responses disable caching. Scripts are restricted to the same origin. Inline styles support preview, waveform and timeline controls. Access to storage or backups exposes unencrypted media, metadata and unlisted tokens. Apply encrypted volumes, restricted service accounts and your own backup access policies.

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
- For PostgreSQL also take [a custom-format dump](https://www.postgresql.org/docs/18/backup-dump.html) while the app is stopped. Use an authorized service profile or password file. For example run `pg_dump --format=custom --file="$BACKUP_DIR/database.dump" ownvero`. Record release commit, database version and SHA-256 checksums. Encrypt backups and apply a retention schedule. See [object storage backups](object-storage.md) for the optional mirror workflow.
- Restore to an isolated location. Verify checksums, restore the matching application version, copy the data tree to a fresh writable volume and restore any PostgreSQL dump into a fresh empty database with `pg_restore --exit-on-error --no-owner --dbname=ownvero_restored "$BACKUP_DIR/database.dump"`. Reapply owner-only permissions on files. Test health, workspace membership, private media, range reads and revocations before switching traffic. A historical backup can revive revoked links. Reapply deletions and key rotations before resuming public access.
- Back up before upgrading. Stop the old service, retain its exact image or source and lockfile, deploy the replacement, then run the same smoke checks. Unexpected schema versions stop startup. For rollback use both the matching old build and pre-upgrade backup. Check for newer writes before replacing data. Never run old and new processes simultaneously on one volume.
- With S3-compatible media storage, the data directory backup and [snapshots](object-storage.md) do not contain bucket objects. Protect the bucket with provider tools and record which bucket and prefix match each catalogue backup.
- Expired links deny new requests immediately. Startup and hourly maintenance remove expired uploads, pending uploads idle for seven days, recordings staged during capture and idle for seven days, and audit entries older than 90 days. Revocation removes metadata and comments transactionally and queues the file for deletion. A failed unlink retries during maintenance. Investigate storage warnings and available disk space. Deleting active data cannot retract prior downloads or backups. Local browser projects have their own lifecycle. Back them up separately.

## Compose verification

On 14 December 2026 the supplied `compose.yaml` ran on Linux x86_64 with Docker Engine 29.9.3, Compose v5.7.1 and containerd snapshotter storage. The build used the pinned Node image digest and needed the `build_ca` secret because the host's egress proxy intercepts TLS. A credentials file with an owner and a publisher, owned by UID 1000 with mode 0400, was mounted as the `workspaces` secret. `PUBLIC_ORIGIN` was `https://localhost:8443`, served by Caddy 2.11.9 with `tls internal` in front of the loopback port.

1. `docker compose config --quiet` succeeded. `docker compose build` and `docker compose up -d`, each with `-f compose.yaml` and the `build_ca` override, reported the container healthy. `/healthz` through the proxy returned `{"ok":true}`. A direct request to 127.0.0.1:4173 with the wrong Host returned 403.
2. `node tools/ownvero.mjs publish tests/server-colours.mp4 --duration 0.3 --download --confirm-publish` through the HTTPS origin, as the publisher, returned a link.
3. The full download matched the fixture's SHA-256. Ranges `0-99`, `1000-1099` (answered as `1000-1073` for the 1,074-byte file) and suffix `-100` returned 206 with exact bytes.
4. `docker compose stop`, `docker compose down` without `-v`, then `up -d` reused the `recordings` volume. The catalogue held no SQLite sidecars after the clean stop. The same link returned identical bytes and metadata, and range `500-599` matched. The container ran as `node` with a read-only root filesystem and all capabilities dropped.
5. `docker compose cp ownvero:/data/. "$BACKUP_DIR"` from the stopped service copied `catalog.sqlite` and the media file.
6. After the object storage changes, `docker compose up -d --build` rebuilt the image on the same volume with the filesystem default. The earlier link returned the same SHA-256 and a WebM publication through the CLI succeeded.

The image was not scanned for vulnerabilities and no remote TLS deployment was tested.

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

The routes are [Studio ZIP](http://127.0.0.1:4173/downloads/Ownvero-self-hosted.zip), [Chromium ZIP](http://127.0.0.1:4173/downloads/Ownvero-Chromium.zip), [Mac disk image](http://127.0.0.1:4173/downloads/Ownvero-macOS-universal.dmg) when supplied, [runtime inventory](http://127.0.0.1:4173/downloads/Ownvero-runtime.cdx.json) and [checksums](http://127.0.0.1:4173/downloads/SHA256SUMS). Substitute your configured origin if needed.
