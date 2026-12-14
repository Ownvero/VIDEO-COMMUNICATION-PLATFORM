import { resolve } from "node:path";

// The same fields, constraints and migration number are used on both engines.
// PostgreSQL needs 64-bit types for byte offsets and Unix milliseconds.
function schema(postgres) {
  const integer = postgres ? "BIGINT" : "INTEGER";
  const real = postgres ? "DOUBLE PRECISION" : "REAL";
  const strict = postgres ? "" : " STRICT";
  return `
  CREATE TABLE uploads (
    id TEXT PRIMARY KEY, workspace TEXT NOT NULL, actor TEXT NOT NULL, token TEXT UNIQUE,
    size ${integer} NOT NULL, "offset" ${integer} DEFAULT 0, mime TEXT NOT NULL, title TEXT NOT NULL,
    duration ${real} NOT NULL, ttl ${integer} NOT NULL, password TEXT, download INTEGER NOT NULL,
    cues TEXT NOT NULL, views INTEGER DEFAULT 0, touched ${integer} NOT NULL, "expiresAt" ${integer},
    idempotency TEXT, UNIQUE(workspace, idempotency)
  )${strict};
  CREATE INDEX library ON uploads(workspace, touched);
  CREATE TABLE comments (
    id TEXT PRIMARY KEY, upload TEXT REFERENCES uploads(id) ON DELETE CASCADE,
    parent TEXT, author TEXT NOT NULL, body TEXT NOT NULL, time ${real} NOT NULL,
    created ${integer} NOT NULL, resolved INTEGER DEFAULT 0
    ${postgres ? ", rowid BIGSERIAL" : ""}
  )${strict};
  CREATE INDEX discussion ON comments(upload, created);
  CREATE TABLE audit (
    created ${integer} NOT NULL, workspace TEXT NOT NULL, actor TEXT NOT NULL,
    event TEXT NOT NULL, "objectHash" TEXT
  )${strict};
  CREATE INDEX auditlog ON audit(workspace, created);
  CREATE TABLE purge (id TEXT PRIMARY KEY)${strict};
 `;
}

function versionCheck(version) {
  if (version !== 1)
    throw Error(
      "Database version not supported. Restore the matching application.",
    );
}

async function sqlite(data) {
  const { DatabaseSync } = await import("node:sqlite");
  const db = new DatabaseSync(resolve(data, "catalog.sqlite"));
  db.exec(
    "PRAGMA foreign_keys=ON; PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA secure_delete=ON;",
  );
  const version = db.prepare("PRAGMA user_version").get().user_version;
  if (version === 0)
    db.exec(
      "BEGIN IMMEDIATE;" + schema(false) + "PRAGMA user_version=1; COMMIT;",
    );
  else versionCheck(version);
  const prepare = (sql) => db.prepare(sql);
  // Keep calls from another request outside a transaction while the transaction
  // callback yields between SQL statements.
  let tail = Promise.resolve();
  function queue(action) {
    const result = tail.then(action);
    tail = result.catch(() => {});
    return result;
  }
  return {
    query: (sql) => ({
      run: (...args) => queue(() => prepare(sql).run(...args)),
      get: (...args) => queue(() => prepare(sql).get(...args)),
      all: (...args) => queue(() => prepare(sql).all(...args)),
    }),
    atomic: (action) =>
      queue(async () => {
        db.exec("BEGIN IMMEDIATE");
        try {
          const result = await action(prepare);
          db.exec("COMMIT");
          return result;
        } catch (error) {
          db.exec("ROLLBACK");
          throw error;
        }
      }),
    close: () => queue(() => db.close()),
  };
}

export function pgOptions(raw) {
  let url;
  try {
    url = new URL(raw);
  } catch {
    throw Error("Invalid PostgreSQL URL.");
  }
  if (
    !["postgresql:", "postgres:"].includes(url.protocol) ||
    !url.hostname ||
    url.pathname.length < 2
  )
    throw Error("Invalid PostgreSQL URL.");
  const socket = url.searchParams.get("host");
  const local = ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname);
  if (socket && (!local || !socket.startsWith("/")))
    throw Error("Expected a local PostgreSQL socket directory.");
  if (
    [...url.searchParams.keys()].some(
      (key) => !["host", "sslmode"].includes(key),
    )
  )
    throw Error("Only host and sslmode URL options supported.");
  const mode =
    url.searchParams.get("sslmode") || (socket ? "disable" : "verify-full");
  if (mode !== "verify-full" && !(mode === "disable" && local))
    throw Error("Remote PostgreSQL requires sslmode=verify-full.");
  return {
    host: socket || url.hostname,
    port: Number(url.port || 5432),
    database: decodeURIComponent(url.pathname.slice(1)),
    user: decodeURIComponent(url.username),
    password: decodeURIComponent(url.password),
    ssl: mode === "verify-full" ? { rejectUnauthorized: true } : false,
    max: 1,
    connect_timeout: 8,
    query_timeout: 15000,
    onnotice: () => {},
    debug: false,
  };
}

function pgQuery(connection) {
  return (text) => {
    // All SQL templates are application constants. Never concatenate caller
    // data. Dollar placeholders bind the separate argument list in the driver.
    let i = 0;
    const template = text.replaceAll("?", () => "$" + ++i);
    async function run(...values) {
      const rows = await connection.unsafe(template, values);
      for (const row of rows) {
        for (const column of [
          "size",
          "offset",
          "ttl",
          "touched",
          "available",
          "received",
          "position",
          "expiresAt",
          "created",
          "total",
          "used",
        ]) {
          if (row[column] == null) continue;
          const n = Number(row[column]);
          if (!Number.isSafeInteger(n))
            throw Error("Database integer exceeds safe bounds.");
          row[column] = n;
        }
      }
      return rows;
    }
    return {
      run,
      all: run,
      get: async (...values) => (await run(...values))[0],
    };
  };
}

async function postgresDatabase(url) {
  const { default: postgres } = await import("postgres");
  const pool = postgres(pgOptions(url));
  try {
    await pool.begin(async (sql) => {
      await sql`CREATE TABLE IF NOT EXISTS ownvero_schema (version INTEGER PRIMARY KEY)`;
      await sql`LOCK TABLE ownvero_schema IN EXCLUSIVE MODE`;
      const rows = await sql`SELECT version FROM ownvero_schema`;
      if (!rows.length) {
        for (const statement of schema(true).split(";"))
          if (statement.trim()) await sql.unsafe(statement);
        await sql`INSERT INTO ownvero_schema VALUES(1)`;
      } else versionCheck(rows[0].version);
    });
    return {
      query: pgQuery(pool),
      atomic: (fn) => pool.begin((tx) => fn(pgQuery(tx))),
      close: () => pool.end(),
    };
  } catch (error) {
    await pool.end();
    throw error;
  }
}

// A second service would share media paths but have independent sessions,
// upload locks and revocation streams. Hold a separate OS-backed SQLite lock
// for the lifetime of this local volume, including when PostgreSQL is in use.
// The OS drops the lock after a hard kill. Never unlink another writer's lock.
export async function connect(options) {
  const { DatabaseSync } = await import("node:sqlite");
  const guard = new DatabaseSync(resolve(options.data, ".writer.sqlite"));
  try {
    guard.exec("BEGIN EXCLUSIVE");
  } catch (error) {
    guard.close();
    if (error.errcode === 5 || error.errcode === 6)
      throw Error(
        "Another Ownvero service is already using this data directory.",
      );
    throw error;
  }
  try {
    const db = await (options.postgres
      ? postgresDatabase(options.postgres)
      : sqlite(options.data));
    return {
      ...db,
      async close() {
        try {
          await db.close();
        } finally {
          guard.close();
        }
      },
    };
  } catch (error) {
    guard.close();
    throw error;
  }
}

// The W4 preview used media_objects with single, sometimes multipart S3
// objects. Never treat a missing migration as a disk-only installation.
export async function legacyMedia(query, postgres) {
  const table = await query(
    postgres
      ? "SELECT to_regclass('media_objects') AS name"
      : "SELECT name FROM sqlite_master WHERE type='table' AND name='media_objects'",
  ).get();
  if (!table?.name) return null;
  // Leave the preview tables intact for offline reconciliation.
  await query(`CREATE TABLE IF NOT EXISTS media_imports (
    upload TEXT PRIMARY KEY, sha256 TEXT NOT NULL, created BIGINT NOT NULL
  )`).run();
  return !!(await query(
    "SELECT 1 FROM media_objects m WHERE NOT EXISTS (SELECT 1 FROM media_imports i WHERE i.upload=m.upload) LIMIT 1",
  ).get());
}
