# Install Ownvero Studio for one user

Use the self-hosted ZIP on a private computer with Node.js 22.22 or later already installed. The installer works offline, requires no administrator privileges and starts only on [127.0.0.1 port 4173](http://127.0.0.1:4173/). Every user and application on this machine with loopback access can act as owner. On shared computers, or for a password, workspace credentials, PostgreSQL, S3, HTTPS or a custom data directory, follow [the operator guide](operations.md) instead.

1. Confirm the ZIP's SHA-256 against a checksum obtained through a trusted channel **before** opening any script. Extract everything into a new private folder. The included file inventory detects changed or missing files. It cannot authenticate the publisher.
2. Open **Install Ownvero.cmd** on Windows or **Install Ownvero.command** on macOS. On Linux run `sh "Install Ownvero.sh"` in a terminal in the extracted directory. On macOS you can also use `zsh "Install Ownvero.command"`. Follow your organisation's policies for unsigned software.
3. Keep the terminal open while using Studio. If the browser does not open, visit [the local library](http://127.0.0.1:4173/). Press Control+C to shut down cleanly before upgrading or backing up.
4. Relaunch using the same installer in the extracted folder or the installed copy inside `~/.ownvero/studio/releases/<version>/`. The installer rechecks the package and reuses the existing release. Use the same browser, profile and address to keep the local library.

For portable use, keep a separate extraction. Running `node server/index.mjs` there creates a local data folder by default. Do not delete it to satisfy a file inventory check. If switching to a per-user installation, extract a clean copy and keep your portable data and backups. Follow the operator guide for migrating server data.

## Headless operation

In the extracted folder, run one command at a time.

- `node tools/install.mjs --verify` verifies the package inventory without installation.
- `node tools/install.mjs --install-only` installs or upgrades without opening a browser or starting the service.
- `node tools/install.mjs --no-browser` installs or upgrades and runs the local service without opening a browser.

The user folder is `~/.ownvero/studio` on Linux and macOS, or `%USERPROFILE%\.ownvero\studio` on Windows. Versioned program files live in `releases/`. The installer records the active release in `active.json` and keeps the publishing catalogue and media in `data/`. Do not run the raw server or portable launcher against these files. To protect existing deployments, the installer refuses to adopt existing data without its matching installation record. It refuses managed-service settings and never imports an existing portable installation.

## Upgrade and recovery

Finish or cancel every export, download the results you want to keep and export valuable editable projects as Ownvero archives. Close all old Studio tabs and extension windows before changing versions. Projects and recording fragments live in the browser, separately from server backups. Stop Studio cleanly, leave space for the new release and an encrypted copy of the catalogue and media, then verify and extract the new ZIP into another folder. Run its installer. An upgrade copies the verified program to a new version folder. Before switching versions, it backs up the stopped SQLite catalogue and media when present and reads the encrypted snapshot back for verification. If backup fails, the previous version remains active. The first launch after switching versions can migrate the catalogue. Check your existing links and any pending publications.

Private recording uploads that are still in progress are part of the media backup. Speech model binaries can be reinstalled and are excluded. Preserve custom model files separately.

Backups remain in `backups/` with a JSON record per completed snapshot. The private `backup.key` file is stored next to that directory. Copy backups and the key to separate, protected storage. The copies on one disk cannot protect against disk loss or anyone with access to your account. Keep old releases and backups until you have tested recovery. No automatic pruning occurs.

For rollback, stop Studio. Preserve the entire current user folder elsewhere. Use the previous version's `tools/snapshot.mjs` and the saved key to [verify and restore](object-storage.md) the matching snapshot into a **new** directory. Start with the previous release in portable mode using `DATA_DIR` pointing at the restored directory. Check the expected links before accepting new writes. Reverting can restore revoked links and discard changes made since the snapshot. The installer refuses in-place downgrades.

If another writer is active, stop it cleanly. Never remove SQLite lock or journal files. If a service crash left sidecars, restart the previous installed version and stop cleanly before upgrading. For an interrupted first installation or missing local records, preserve the whole user folder and recover from backup before starting an empty installation.
