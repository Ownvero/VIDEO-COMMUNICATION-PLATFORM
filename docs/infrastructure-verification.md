# Infrastructure verification and security assessment

**14 December 2026 · Ownvero 0.4.0-rc.2 · Linux x86_64**

## Candidate service checks

The [service log](evidence/rc2/service.txt) records tests against the service code at `51a4d80` and earlier integration milestones where indicated. These checks cover a single process and disposable local services. They do not qualify a public deployment.

| Check | Observed outcome |
| --- | --- |
| SQLite, S3, cross-workspace permissions, HTTP, SDK and CLI | 38 passed with zero skips. The simultaneous upload check published six distinct 1 MiB files from six publisher accounts in two workspaces, then checked exact downloads, access boundaries and quotas. |
| PostgreSQL TLS and recovery | The client rejected an untrusted PostgreSQL 17.12 certificate. After trusting that temporary certificate, it negotiated TLS 1.3 on loopback. All 14 HTTP checks passed. Four recovery tests also passed, including a PostgreSQL custom dump and encrypted restore to an empty database. Some checks overlap the SQLite suite. |
| Cold upgrade and rollback | Both databases upgraded from `e660df4`. The old service ran again against freshly restored pre-upgrade snapshots. Team access, guest denial, MP4 bytes and the review survived. A revoked link became live again on rollback until the test reapplied revocation. |
| Integrity and resilience | The service rejected wrong part checksums, a modified staged file, a late upload after sign-out and a second service on one volume. A hard kill released the writer lock and the service resumed at the committed offset. An earlier 4,294,969,408-byte encrypted snapshot restored fully with a marker beyond 4 GiB. |
| Publication and encryption | The queue resumed after denied S3 credentials and restart. A rotated publisher key invalidated prior approval. Encrypted S3 reads passed record and object boundaries. Wrong keys failed closed, changed ciphertext failed authentication, and a portable SQLite backup restored without bucket credentials. |
| Transport and dependencies | A local HTTPS reverse proxy and S3 service passed verified certificate checks, guest denial and revocation. The npm registry audit reported zero vulnerabilities across 60 dependencies at test time. |
| Docker | The build used the [optional CA secret](operations.md#build-behind-a-private-certificate-authority). A rootless Docker port collision interrupted the first restart. A separate disposable stack passed the health, authorization, persistent media, exact range and revocation checks. |

See [upgrade drills](operations.md#test-an-upgrade-and-rollback), [large backup checks](operations.md#files-above-4-gib), [publication retries](operations.md#durable-publication) and [S3 encryption](object-storage.md#encrypt-live-s3-media). Operators must still qualify the intended database, certificate chain, IAM, bucket, volumes, key recovery and sustained workload. Obtain independent review of security, cryptography and privacy.

## Previous candidate evidence for 0.4.0-rc.1

The service passed the checks below in an isolated environment. A controlled internal deployment is reasonable with private storage, individual workspace keys and TLS. Public production deployment still needs independent security review, operator recovery drills and capacity testing on the intended infrastructure.

### What ran

The [recorded test output](evidence/infrastructure.txt) covers source `a76e3965b18b3d2003ec00032bbfc61e94cf421c`. Host tools were Node 24.22.3 and npm 11.19.1. The Docker runtime used Node 22.23.4. The checks ran under shared load with reduced scheduling priority. Timings in the log are diagnostic only.

| Check | Outcome | Scope |
| --- | --- | --- |
| SQLite, storage, recovery and access | 17 passed, 0 skipped | Real HTTP requests, killed uploader and restored media, quota, expiry, passwords, role boundaries, discovery, comments, range requests and S3. |
| PostgreSQL 17.12 | 8 passed, 0 skipped | The server suite ran against fresh databases in a local PostgreSQL container. Each database was dropped after its test. |
| Docker Engine 29.9.2 and Compose 2.40.3 | Passed | The non-root container became healthy, rejected an unexpected Host and anonymous publishing access, issued a secure session and persisted a real MP4 across stop/start. Previous sessions failed. Playback bytes matched the requested range, download policy returned 403 and revocation returned 404. |
| S3 through rclone 1.76.1 | Passed | SigV4, bad credentials, storage retry, signed cross-block ranges and suffix reads, HTTP 416, disk staging cleanup, destination mismatch, a failed deletion and successful restart purge. The deferred deletion warning in the log comes from deliberately denied storage credentials. |
| Local HTTPS | Passed | A trusted, temporary loopback certificate protected both a reverse proxy and an S3 service. The test rejected an unexpected Origin and anonymous team media access, then verified an exact MP4 download and revoked the link. |
| npm audit | 0 reported vulnerabilities in 60 dependencies | Registry advisory check for the lockfile at test time. Image packages and external executables require separate review. |

The first non-root container launch failed with `EACCES` on `/app/server/index.mjs` when a private source checkout supplied owner-only files. Commit `aa90b65` corrected the runtime file modes and added the Compose test. The cloud network also required the proxy CA during npm installation. For this run a temporary Dockerfile mounted that certificate as a BuildKit secret, set `NODE_EXTRA_CA_CERTS` for npm with strict TLS, limited npm retries and set `GOMAXPROCS=1` for the build. The runtime stages matched the checked-in Dockerfile. No CA or credential was baked into the image. The image ID in the log identifies a local test build.

### Recovery evidence

- An isolated SQLite upgrade from `f1101cc` to `a76e396` preserved the owner listing, share token, WebM bytes and comment. The old binary reopened the pre-upgrade encrypted snapshot restored into a fresh directory and returned the same data.
- The S3 integration test restored a mixed local/remote SQLite catalogue into a fresh installation with no bucket. Both original videos matched byte for byte. Attempts to take a disk-only snapshot of that source failed explicitly.
- A separate drill on the server sources at `86df77b` paired a PostgreSQL custom dump with a cold copy of the data directory and the backing files of a loopback S3 bucket. A new database and fresh bucket root under the original test endpoint returned the same MP4 and comment. A separate `rclone copy` and `rclone check --download` found one matching object and zero differences. Revocation on the restored instance returned 404 on the next download.
- The expanded audience test at `917d50b` passed after rotating a reviewer key, removing a publisher and downgrading an original owner. Old sessions and removed keys lost access. This rerun is separate from the 17-test total.

## Reproduction

Install the repository dependencies. Run the following in a trusted local checkout with rclone supporting `serve s3` and a disposable PostgreSQL administration URL supplied through the environment. The PostgreSQL test creates and drops uniquely named databases. Keep its credentials out of shell history. The Compose script creates and removes its own temporary stack. Use the [deployment guide](operations.md) for secret permissions and image selection.

```sh
export TEST_RCLONE=/absolute/path/to/rclone
node --test --test-concurrency=1 tests/s3.mjs tests/server.mjs tests/server-recovery.mjs tests/share-review.mjs tests/audience.mjs
OWNVERO_TEST_POSTGRES="$DISPOSABLE_PG_URL" node --test tests/server.mjs
node scripts/verify-compose.mjs
npm audit --json
```

Generate a one-day test certificate in a new private directory. This trusts the test certificate for one process and leaves system trust unchanged.

```sh
tls_dir="$(mktemp -d)"
openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:prime256v1 -nodes \
  -keyout "$tls_dir/test.key" -out "$tls_dir/test.pem" -days 1 \
  -subj "/CN=127.0.0.1" -addext "subjectAltName=IP:127.0.0.1"
NODE_EXTRA_CA_CERTS="$tls_dir/test.pem" node scripts/verify-tls.mjs "$tls_dir/test.pem" "$tls_dir/test.key"
unlink "$tls_dir/test.key"
unlink "$tls_dir/test.pem"
rmdir "$tls_dir"
```

## Security boundaries and residual risk

- **Identity and isolation.** External binding requires an exact HTTPS origin and credentials. Use a distinct, high-entropy key per actor and the least privileged role. The default unkeyed loopback service grants local owner rights. A stolen key grants its holder the assigned role until rotation and restart. There is no built-in second factor. Keep operator keys outside the image and data backup.
- **Sharing.** Public links permit discovery and framing of a script-free embed. Unlisted links are bearer secrets. Password grants expire and use scrypt verification. Team playback requires a matching session. Download controls cannot prevent authorized viewers saving playable bytes. Keep link paths and credential headers out of logs.
- **Storage and retention.** Use one server process. Local storage contains unencrypted application data. Live S3 objects require explicit encryption configuration or a bucket encryption policy. Enforce private buckets, encrypted disks, TLS and limited service identities. An S3 outage can delay cleanup after immediate access revocation. Monitor deletion warnings and old bucket versions. A restore can revive revoked links. Reconcile retention and access changes before reconnecting traffic. See [backup procedures](object-storage.md).
- **Service availability.** Per-process locks and rate limits do not coordinate across replicas. Limit connection concurrency at the proxy and budget for full upload staging. The health check verifies database access. Monitor actual object reads and writes separately. Cloud provider IAM, identity federation, remote PostgreSQL TLS, public certificates, storage exhaustion, sustained concurrent uploads and regional failure remain unverified.
- **Content and supply chain.** Header and container checks reject malformed uploads but do not establish codec safety. Restrict publishing to trusted users. Protect optional model and executable paths. Independent review of media parsers, cryptography, container packages and privacy policy remains open.
