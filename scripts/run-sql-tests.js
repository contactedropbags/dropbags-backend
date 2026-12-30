const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFileSync, spawnSync } = require("node:child_process");
const { Client } = require("pg");

const ROOT = path.resolve(__dirname, "..");
const MIGRATIONS_DIR = path.join(ROOT, "migrations");
const PG_PORT = String(process.env.TEST_PG_PORT || 55432);
const DB_NAME = "dropbags_test";

function findPgBinDir() {
  const candidates = [
    process.env.PG_BIN_DIR,
    "/opt/homebrew/opt/postgresql@16/bin",
    "/usr/local/opt/postgresql@16/bin",
    "/opt/homebrew/bin",
    "/usr/local/bin",
  ].filter(Boolean);

  for (const dir of candidates) {
    if (fs.existsSync(path.join(dir, "initdb")) && fs.existsSync(path.join(dir, "pg_ctl"))) {
      return dir;
    }
  }
  throw new Error(
    "Binaires PostgreSQL 16 introuvables (initdb/pg_ctl). Définissez PG_BIN_DIR ou installez postgresql@16."
  );
}

async function applyMigrations(connectionString) {
  const files = fs
    .readdirSync(MIGRATIONS_DIR)
    .filter((f) => f.endsWith(".sql"))
    .sort();

  const client = new Client({ connectionString });
  await client.connect();
  try {
    for (const file of files) {
      const sql = fs.readFileSync(path.join(MIGRATIONS_DIR, file), "utf8");
      console.log(`[test:sql] Applying migration: ${file}`);
      await client.query(sql);
    }
  } finally {
    await client.end();
  }
}

async function main() {
  const pgBin = findPgBinDir();
  const baseDir = fs.mkdtempSync(path.join(os.tmpdir(), "dropbags-pg-test-"));
  const dataDir = path.join(baseDir, "pgdata");
  const socketDir = path.join(baseDir, "sock");
  fs.mkdirSync(socketDir, { recursive: true });
  const logFile = path.join(baseDir, "postgres.log");

  let started = false;
  try {
    console.log(`[test:sql] Initializing isolated PostgreSQL cluster in ${dataDir} (port ${PG_PORT})`);
    execFileSync(path.join(pgBin, "initdb"), [
      "-D",
      dataDir,
      "-A",
      "trust",
      "-E",
      "UTF8",
      "--no-locale",
    ], { stdio: "pipe" });

    execFileSync(path.join(pgBin, "pg_ctl"), [
      "-D",
      dataDir,
      "-l",
      logFile,
      "-o",
      `-p ${PG_PORT} -h 127.0.0.1 -k ${socketDir}`,
      "start",
    ], { stdio: "pipe" });
    started = true;

    execFileSync(path.join(pgBin, "createdb"), [
      "-h",
      "127.0.0.1",
      "-p",
      PG_PORT,
      DB_NAME,
    ], { stdio: "pipe" });

    const connectionString = `postgres://127.0.0.1:${PG_PORT}/${DB_NAME}`;
    await applyMigrations(connectionString);
    console.log("[test:sql] All migrations applied successfully.");

    const testRun = spawnSync(
      process.execPath,
      [
        "--test",
        path.join(ROOT, "test/lot1-sql-integration.test.js"),
        path.join(ROOT, "test/lot2-sql-integration.test.js"),
      ],
      {
        stdio: "inherit",
        env: {
          ...process.env,
          NODE_ENV: "test",
          TEST_DATABASE_URL: connectionString,
        },
      }
    );

    if (testRun.status !== 0) {
      process.exitCode = testRun.status || 1;
    }
  } finally {
    if (started) {
      console.log("[test:sql] Stopping isolated PostgreSQL test instance...");
      try {
        execFileSync(path.join(pgBin, "pg_ctl"), ["-D", dataDir, "-m", "fast", "stop"], {
          stdio: "pipe",
        });
      } catch (stopErr) {
        console.error("[test:sql] Stop warning:", stopErr.message);
      }
    }
    const safeTmpPrefix = path.join(os.tmpdir(), "dropbags-pg-test-");
    if (baseDir && baseDir.startsWith(safeTmpPrefix)) {
      fs.rmSync(baseDir, { recursive: true, force: true });
      console.log("[test:sql] Isolated test data directory removed.");
    }
  }
}

main().catch((err) => {
  console.error("[test:sql] FAILED:", err.message);
  process.exit(1);
});
