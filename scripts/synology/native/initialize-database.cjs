const fs = require("node:fs");
const path = require("node:path");
const { createRequire } = require("node:module");
const appRequire = createRequire(path.join(__dirname, "app/package.json"));
const { Client } = appRequire("pg");

async function main() {
  const config = JSON.parse(fs.readFileSync(process.argv[2], "utf8")).configuration;
  const client = new Client({ connectionString: config.environment.DATABASE_URL, connectionTimeoutMillis: 10000 });
  await client.connect();
  try {
    const { rows } = await client.query("SELECT rolsuper, rolcreatedb, rolcreaterole FROM pg_roles WHERE rolname = current_user");
    if (rows.length !== 1 || rows[0].rolsuper || rows[0].rolcreatedb || rows[0].rolcreaterole)
      throw new Error("A restricted application role is required");
    const { rows: extensions } = await client.query(
      "SELECT extname FROM pg_extension WHERE extname IN ('uuid-ossp', 'pg_trgm', 'unaccent', 'vector')",
    );
    if (extensions.length !== 4) throw new Error("Install the required PostgreSQL extensions in this database before setup");
    if (process.argv[3] === "empty") {
      const { rows: tables } = await client.query("SELECT 1 FROM pg_tables WHERE schemaname NOT IN ('pg_catalog', 'information_schema') LIMIT 1");
      if (tables.length) throw new Error("Initial installation requires a dedicated empty database");
    } else if (process.argv[3] !== "resume") throw new Error("Unknown initialization phase");
    console.log(JSON.stringify({ databasePreflightPassed: true }));
  } finally {
    await client.end();
  }
}
main().catch(() => {
  console.error("Application database preflight failed");
  process.exitCode = 1;
});
