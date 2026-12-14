#!/usr/bin/env node
// Offline upgrade of the W4 preview's completed single-object S3 media.
// Operate on a stopped copy. The source bucket is only ever read. Existing
// uploads, review metadata, access rules and tokens retain their identities.
import { createHash } from "node:crypto";
import {
  link,
  lstat,
  mkdtemp,
  open,
  readFile,
  rm,
  statfs,
  unlink,
} from "node:fs/promises";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { config } from "../server/auth.mjs";
import { connect, legacyMedia } from "../server/database.mjs";
import { FileSource } from "../server/files.mjs";
import { append, CHUNK, MIME, validateFile } from "../server/media.mjs";
import { objectKey, S3Storage } from "./s3.mjs";

async function verify(path, row, expected) {
  const stats = await lstat(path);
  if (!stats.isFile() || stats.nlink !== 1 || stats.size !== row.size)
    throw Error(
      "Unexpected existing file. The importer never overwrites media.",
    );
  const source = await FileSource.open(path);
  const hash = createHash("sha256");
  for await (const bytes of source.stream()) hash.update(bytes);
  if (hash.digest("hex") !== expected)
    throw Error(
      "Local and source recordings differ. Check the restored volume.",
    );
  await validateFile(path, row);
}

async function transfer(bucket, row, data, media) {
  const { id, size, location, etag } = row;
  const file = join(media, id + ".bin");
  const temporary = await mkdtemp(join(data, ".ownvero-import-"));
  const scratch = join(temporary, id + ".bin");
  try {
    const hash = createHash("sha256");
    for (let at = 0; at < size; at += CHUNK) {
      const end = Math.min(size, at + CHUNK) - 1;
      const parts = [];
      for await (const bytes of bucket.read(
        location,
        at,
        end,
        size,
        undefined,
        etag,
      ))
        parts.push(bytes);
      const bytes = Buffer.concat(parts);
      hash.update(bytes);
      await append(scratch, at, bytes);
    }
    const expected = hash.digest("hex");
    await verify(scratch, row, expected);
    try {
      // This is exclusive. A lost database reply can leave a valid copy in
      // place, which a retry can adopt only if every byte matches.
      await link(scratch, file);
      await unlink(scratch);
    } catch (error) {
      if (error.code !== "EEXIST") throw error;
      await verify(file, row, expected);
    }
    if (process.platform !== "win32") {
      const directory = await open(media, "r");
      try {
        await directory.sync();
      } finally {
        await directory.close();
      }
    }
    return expected;
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
}

export async function importMedia({
  data,
  credentials,
  apply = false,
  env = process.env,
}) {
  const options = config({
    DATA_DIR: data,
    POSTGRES_URL: env.POSTGRES_URL,
    POSTGRES_URL_FILE: env.POSTGRES_URL_FILE,
    RESERVE_BYTES: env.RESERVE_BYTES,
  });
  const media = join(data, "media");
  if (
    !(await lstat(data)).isDirectory() ||
    !(await lstat(media)).isDirectory() ||
    (!options.postgres && !(await lstat(join(data, "catalog.sqlite"))).isFile())
  )
    throw Error("Expected an offline copy of a data directory.");
  const bucket = new S3Storage(JSON.parse(await readFile(credentials, "utf8")));
  const db = await connect(options);
  try {
    const pending = await legacyMedia(db.query, options.postgres);
    if (pending == null) throw Error("No W4 media_objects catalogue found.");
    const rows = await db
      .query(
        `SELECT u.id,u.size,u.mime,u.token,u."offset",m.location,m.assembled
      FROM media_objects m LEFT JOIN uploads u ON u.id=m.upload
      WHERE NOT EXISTS (SELECT 1 FROM media_imports i WHERE i.upload=m.upload)
      ORDER BY m.upload`,
      )
      .all();
    let bytes = 0;
    for (const row of rows) {
      if (!row.id || !row.assembled || !row.token || row.size !== row.offset)
        throw Error(
          "Finish pending uploads and object deletions on the preview build before importing.",
        );
      if (
        !/^[a-zA-Z0-9_-]{32}$/.test(row.id) ||
        !objectKey(row.location).endsWith("/" + row.id) ||
        !MIME.test(row.mime) ||
        !Number.isSafeInteger(row.size) ||
        row.size <= 0 ||
        row.size > 20 * 2 ** 30
      )
        throw Error("Invalid legacy recording metadata.");
      row.etag = await bucket.version(row.location, row.size);
      bytes += row.size;
      if (!Number.isSafeInteger(bytes))
        throw Error("Import size exceeds supported limits.");
    }
    const free = await statfs(data);
    if (free.bavail * free.bsize - bytes < options.reserve)
      throw Error("Not enough free space on the restored volume.");
    if (apply)
      for (const row of rows) {
        const sha256 = await transfer(bucket, row, data, media);
        await db
          .query(
            "INSERT INTO media_imports(upload,sha256,created) VALUES(?,?,?)",
          )
          .run(row.id, sha256, Date.now());
      }
    return {
      recordings: rows.length,
      bytes,
      imported: apply ? rows.length : 0,
    };
  } finally {
    await db.close();
  }
}

if (import.meta.main) {
  try {
    const { values, positionals } = parseArgs({
      allowPositionals: true,
      options: {
        "legacy-s3-file": { type: "string" },
        apply: { type: "boolean" },
      },
    });
    if (positionals.length !== 1 || !values["legacy-s3-file"])
      throw Error("Missing arguments.");
    const summary = await importMedia({
      data: positionals[0],
      credentials: values["legacy-s3-file"],
      apply: values.apply,
    });
    console.log(JSON.stringify(summary));
  } catch (error) {
    // Native errors can include secrets and database connection strings.
    const reason = error.s3Status
      ? "Source storage returned HTTP " + error.s3Status + "."
      : /^(Finish pending uploads|No W4 |Invalid legacy |Not enough free space|Legacy media |Local and source |Unexpected existing |Another Ownvero |Expected an offline )/.test(
            error.message,
          )
        ? error.message
        : "Check the offline data copy, database, source credentials and media integrity.";
    console.error("Import stopped.", reason, "See docs/rc3-staging.md.");
    process.exitCode = 1;
  }
}
