import pg from "pg";

const { Pool } = pg;

export type DatabasePool = InstanceType<typeof Pool>;

export function createDatabasePool(databaseUrl: string): DatabasePool {
  const pool = new Pool({
    connectionString: databaseUrl,
    max: 10,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 5_000,
  });
  // An idle connection dropped by the server (a database restart, an administrator's terminate) is an
  // 'error' on the pool; without a listener it ends the process. The pool discards that client and the
  // next query opens a new connection.
  pool.on("error", (error) => {
    console.warn(JSON.stringify({ event: "database_idle_connection_lost", code: (error as { code?: string }).code ?? null, message: error.message }));
  });
  return pool;
}

