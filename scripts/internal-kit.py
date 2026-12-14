#!/usr/bin/env python3
"""Bundle reviewed RC assets and the committed source snapshot for offline QA."""
from hashlib import sha256
from datetime import datetime, timezone
from io import BytesIO
import json
from pathlib import Path, PurePosixPath
import subprocess
import tempfile
from zipfile import ZipFile, ZipInfo, ZIP_DEFLATED, ZIP_STORED


def git(*args):
    return subprocess.check_output(["git", *args])


def require(passed, reason):
    if not passed:
        raise ValueError(reason)


def safe_member(entry):
    name = PurePosixPath(entry.filename)
    require(name.parts and name.as_posix() == entry.filename.rstrip("/") and
            not name.is_absolute() and ".." not in name.parts and
            "\\" not in entry.filename and ":" not in entry.filename and
            (entry.external_attr >> 16) & 0o170000 != 0o120000,
            f"Unsafe archive member {name}")


def main():
    require(not git("status", "--porcelain"), "Build from a clean release checkout.")
    revision = git("rev-parse", "HEAD").decode().strip()
    timestamp = int(git("show", "-s", "--format=%ct", revision))
    frozen = datetime.fromtimestamp(timestamp, timezone.utc).timetuple()[:6]
    version = json.loads(Path("package.json").read_text())["version"]
    require("-rc." in version, "This script produces internal release candidates only.")
    name = f"Ownvero-{version}-internal"
    assets = Path("artifacts")
    expected = {"Ownvero-self-hosted.zip", "Ownvero-Chromium.zip",
                "Ownvero-runtime.cdx.json", f"Ownvero-{version}-linux-x64.tar.gz",
                f"Ownvero-{version}-windows-x64-setup.exe"}
    manifest = assets / "SHA256SUMS"
    files_manifest = manifest.read_bytes()
    track = "rc" + version.split("-rc.")[1]
    tested = Path("docs/evidence") / track / "SHA256SUMS"
    require(tested.read_bytes() == files_manifest,
            "Distribution differs from the tested release manifest. Verify and record the build first.")
    for line in files_manifest.decode().splitlines():
        digest, file = line.split("  ")
        require(file in expected, f"Unexpected or duplicate asset {file}")
        expected.remove(file)
        path = assets / file
        require(not path.is_symlink() and sha256(path.read_bytes()).hexdigest() == digest,
                f"Checksum failed for {file}")
    require(not expected, f"Missing release assets {expected}")
    destination = assets / (name + ".zip")
    with tempfile.TemporaryDirectory(dir=assets) as temp:
        root = Path(temp) / name
        dist = root / "Downloads"
        dist.mkdir(parents=True)
        (dist / manifest.name).write_bytes(files_manifest)
        for line in files_manifest.decode().splitlines():
            digest, file = line.split("  ")
            content = (assets / file).read_bytes()
            require(sha256(content).hexdigest() == digest, f"Changed during packaging {file}")
            (dist / file).write_bytes(content)
        studio = root / "Studio"
        with ZipFile(dist / "Ownvero-self-hosted.zip") as package:
            for entry in package.infolist():
                safe_member(entry)
                package.extract(entry, studio)
        require(json.loads((studio / "package.json").read_text())["version"] == version,
                "Studio version mismatch")
        # Verify the distributor and portable editions use one runtime.
        for item in ["Ownvero-runtime.cdx.json", "server/index.mjs", "tools/install.mjs",
                     "dist/app.js", "dist/app.css", "dist/sw.js"]:
            original = dist / item if item.endswith(".json") else Path(item)
            require((studio / item).read_bytes() == original.read_bytes(),
                    f"Studio does not match this build at {item}")
        with ZipFile(dist / "Ownvero-Chromium.zip") as extension:
            require(extension.testzip() is None, "Corrupt extension")
            for entry in extension.infolist():
                safe_member(entry)
                if entry.filename not in {"launch.js", "manifest.json", "THIRD-PARTY-NOTICES.txt"}:
                    require(extension.read(entry) == (studio / "dist" / entry.filename).read_bytes(),
                            f"Extension does not match Studio at {entry.filename}")
            for relative in ["manifest.json", "launch.js"]:
                require(extension.read(relative) == (Path("extension") / relative).read_bytes(),
                        f"Extension file has changed at {relative}")
            require(extension.read("app.js") == (studio / "dist/app.js").read_bytes(),
                    "Extension requires Studio")
        subprocess.run(["node", "tools/install.mjs", "--verify"], cwd=studio, check=True)
        for script in [*studio.glob("*.sh"), *studio.glob("*.command")]:
            script.chmod(0o755)
        with ZipFile(BytesIO(git("archive", "--format=zip", revision))) as source:
            for entry in source.infolist():
                safe_member(entry)
                target = Path(source.extract(entry, root / "Engineering"))
                if not entry.is_dir() and (entry.external_attr >> 16) & 0o111:
                    target.chmod(0o755)
        (root / "START HERE.txt").write_text(f"""Ownvero {version}   |   Internal testing only
Source commit {revision}

Extract this entire folder. Keep it private. Use disposable recordings.
Sustained capture under load failed the quality gate. Review motion and sound
before sharing. Read Engineering/docs/rc3.md for evidence and open actions.

Start Studio
Install Node.js 22.22 or later. From Studio run node tools/install.mjs --verify.
For a per-user installation use Install Ownvero.cmd on Windows,
Install Ownvero.command on macOS or sh "Install Ownvero.sh" on Linux.
For portable use, extract a separate copy to keep its data out of the
installer. In that copy of Studio run node server/index.mjs then open
http://127.0.0.1:4173 in a fresh Chromium profile. No npm install is needed.
The local default allows users of this computer to publish.
Finish your exports, download the files and close all old Studio windows.
Back up the browser library and server data before any upgrade. Check
Studio/docs/rc3-staging.md for older S3 preview installations.

Evaluate
1. Choose Try Smart edit. Preview the edit and open Guide.
2. Check recording quality before recording. Use a non-sensitive clip.
3. Export an editable archive, import it again, check audio, motion and captions.
4. For review tests, publish only approved material and revoke the link afterward.
5. Follow Engineering/docs/remaining-actions.md for device and release gates.

Downloads contains the byte-identical Studio ZIP, Chromium extension ZIP,
experimental Linux CLI archive, unsigned Windows x64 setup, npm inventory
and their checksums. See Engineering/docs/linux.md and windows.md.
A native Mac build requires Apple tooling and is excluded. No model weights
or cloud accounts are bundled. See Studio/docs/transcription.md.
Engineering contains the release source, test scripts and evidence.
SHA256SUMS at this folder's root covers each file except itself.

Optional offline evidence review
From this folder run node Engineering/scripts/verify-rc3-evidence.mjs Downloads
to check the five distribution files, test totals and archived measurements.
A successful check confirms the recorded evidence, including failed capture
gates. It does not qualify your machine. Check the outer ZIP checksum first.
""", encoding="utf-8")
        files = sorted(p for p in root.rglob("*") if p.is_file())
        sums = root / "SHA256SUMS"
        sums.write_text("".join(
            f"{sha256(p.read_bytes()).hexdigest()}  {p.relative_to(root).as_posix()}\n"
            for p in files))
        staged = root.parent / "candidate.zip"
        with ZipFile(staged, "w", compression=ZIP_DEFLATED, compresslevel=6) as out:
            for file in [*files, sums]:
                store = file.suffix in {".zip", ".png", ".webm", ".mp4", ".gz", ".exe"}
                entry = ZipInfo(file.relative_to(root.parent).as_posix(), frozen)
                entry.create_system = 3
                mode = 0o100755 if file.stat().st_mode & 0o111 else 0o100644
                entry.external_attr = mode << 16
                out.writestr(entry, file.read_bytes(),
                             compress_type=ZIP_STORED if store else ZIP_DEFLATED)
        with ZipFile(staged) as package:
            require(package.testzip() is None, "Archive CRC failure")
            for line in sums.read_text().splitlines():
                digest, rel = line.split("  ", 1)
                require(sha256(package.read(name + "/" + rel)).hexdigest() == digest,
                        f"Archive verification failed for {rel}")
        staged.replace(destination)
    line = sha256(destination.read_bytes()).hexdigest() + "  " + destination.name
    destination.with_suffix(".zip.sha256").write_text(line + "\n")
    print(f"Verified {len(files)} files from {revision}")
    print(line)


if __name__ == "__main__":
    main()
