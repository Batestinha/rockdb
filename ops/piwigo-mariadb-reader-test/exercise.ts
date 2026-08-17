import assert from "node:assert/strict";
import mariadb, { type Connection, type UpsertResult } from "mariadb";
import {
  PiwigoMariaDbSourceReader,
  PiwigoMariaDbSourceReaderError,
  type MariaDbConnectionFactory,
  type MariaDbSession,
} from "../../packages/migration-tools/src/piwigo-mariadb-source-reader.js";

type QueryValue = string | number | boolean | null;

interface Deferred {
  promise: Promise<void>;
  resolve(): void;
}

interface ProcessRow {
  id: number;
  state: string | null;
  info: string | null;
}

interface ValueRow {
  value: string;
}

interface QueryHooks {
  before?(sql: string): Promise<void>;
  after?(sql: string): Promise<void>;
  failed?(sql: string): Promise<void>;
}

const rootUrl = requiredEnvironment("TOPOMARE_PIWIGO_MARIADB_TEST_ROOT_URL");
const snapshotUrl = siblingUrl(rootUrl, "snapshot", "local-test-only-snapshot");
const noLockUrl = siblingUrl(rootUrl, "snapshot_no_lock", "local-test-only-no-lock");
const writerUrl = siblingUrl(rootUrl, "fixture_writer", "local-test-only-writer");

const observer = await mariadb.createConnection(connectionOptions(rootUrl));
const snapshotConnection = await mariadb.createConnection(connectionOptions(snapshotUrl));
const myIsamWriter = await mariadb.createConnection(connectionOptions(writerUrl));
const innoDbWriter = await mariadb.createConnection(connectionOptions(writerUrl));

try {
  const lockAcquired = deferred();
  const myIsamWrite = writeAfterLock(
    lockAcquired.promise,
    myIsamWriter,
    "UPDATE piwigo_users SET username = 'after-myisam' WHERE id = 4",
  );
  const innoDbWrite = writeAfterLock(
    lockAcquired.promise,
    innoDbWriter,
    "UPDATE piwigo_wabp_whatsapp_links SET scope_id = 'after-innodb' WHERE user_id = 4",
  );

  const writerIds = requiredThreadIds(myIsamWriter, innoDbWriter);
  let observedBlockingStates: string[] | undefined;
  const snapshotQueries: string[] = [];
  let snapshotFailedQuery: string | undefined;
  const factory = singleConnectionFactory(snapshotUrl, snapshotConnection, {
    async before(sql) {
      snapshotQueries.push(sql);
    },
    async after(sql) {
      if (sql === "FLUSH TABLES WITH READ LOCK") {
        lockAcquired.resolve();
        return;
      }
      if (sql === "START TRANSACTION WITH CONSISTENT SNAPSHOT, READ ONLY") {
        observedBlockingStates = await waitForBlockedWriters(observer, writerIds);
      }
    },
    async failed(sql) {
      snapshotFailedQuery ??= sql;
    },
  });

  const source = await new PiwigoMariaDbSourceReader({
    connectionUrl: snapshotUrl,
    tablePrefix: "piwigo_",
    sourceTimeZone: "+00:00",
    connectionFactory: factory,
  }).readFrozenSourceRows().catch((error: unknown) => {
    throw new Error(
      `snapshot reader failed at fixed query: ${snapshotFailedQuery ?? snapshotQueries.at(-1) ?? "none"}`,
      { cause: error },
    );
  }) as {
    users: Array<{ id: number; username: string; mailAddress: string | null }>;
    finalizedWabpLinks: Array<{
      userId: number;
      scopeId: string;
      whatsappJid: string;
      linkedOn: string;
      lastUsedOn: string | null;
    }>;
  };

  assert.equal(observedBlockingStates?.length, 2);
  assert.deepEqual(source.users, [{
    id: 4,
    username: "before-myisam",
    mailAddress: "fixture@example.test",
  }]);
  assert.deepEqual(source.finalizedWabpLinks, [{
    userId: 4,
    scopeId: "before-innodb",
    whatsappJid: "351900000000@c.us",
    linkedOn: "2026-08-01T11:00:00Z",
    lastUsedOn: null,
  }]);

  await Promise.all([myIsamWrite, innoDbWrite]);
  assert.equal(
    await scalar(observer, "SELECT username AS value FROM piwigo_users WHERE id = 4"),
    "after-myisam",
  );
  assert.equal(
    await scalar(
      observer,
      "SELECT scope_id AS value FROM piwigo_wabp_whatsapp_links WHERE user_id = 4",
    ),
    "after-innodb",
  );

  const postUnlockSource = await new PiwigoMariaDbSourceReader({
    connectionUrl: snapshotUrl,
    tablePrefix: "piwigo_",
    sourceTimeZone: "+00:00",
  }).readFrozenSourceRows() as {
    users: Array<{ username: string }>;
    finalizedWabpLinks: Array<{ scopeId: string }>;
  };
  assert.equal(postUnlockSource.users[0]?.username, "after-myisam");
  assert.equal(postUnlockSource.finalizedWabpLinks[0]?.scopeId, "after-innodb");

  const grants = await observer.query<Record<string, string>[]>(
    "SHOW GRANTS FOR 'snapshot_no_lock'@'%'",
  );
  assert.equal(JSON.stringify(grants).includes("RELOAD"), false);

  const deniedConnection = await mariadb.createConnection(connectionOptions(noLockUrl));
  const deniedQueries: string[] = [];
  const deniedFactory = singleConnectionFactory(noLockUrl, deniedConnection, {
    async before(sql) {
      deniedQueries.push(sql);
    },
  });
  const deniedError = await new PiwigoMariaDbSourceReader({
    connectionUrl: noLockUrl,
    tablePrefix: "piwigo_",
    sourceTimeZone: "+00:00",
    connectionFactory: deniedFactory,
  }).readFrozenSourceRows().catch((error: unknown) => error);
  assert.deepEqual(deniedQueries, ["FLUSH TABLES WITH READ LOCK"]);
  assert.equal(deniedError instanceof PiwigoMariaDbSourceReaderError, true);
  assert.equal((deniedError as PiwigoMariaDbSourceReaderError).code, "source_read_failed");
  assert.equal(
    (deniedError as Error).message,
    "the frozen Piwigo MariaDB source could not be read",
  );
} finally {
  await Promise.allSettled([
    observer.end(),
    snapshotConnection.end(),
    myIsamWriter.end(),
    innoDbWriter.end(),
  ]);
}

process.stdout.write(
  "Piwigo MariaDB reader integration passed: both engines blocked, all-before snapshot, production factory, no-lock failure.\n",
);

function requiredEnvironment(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`${name} must be set`);
  return value;
}

function siblingUrl(root: string, username: string, password: string): string {
  const url = new URL(root);
  url.username = username;
  url.password = password;
  return url.toString();
}

function connectionOptions(connectionUrl: string): mariadb.ConnectionConfig {
  const url = new URL(connectionUrl);
  assert.equal(url.protocol, "mariadb:");
  return {
    host: url.hostname,
    port: url.port === "" ? 3306 : Number(url.port),
    user: decodeURIComponent(url.username),
    password: decodeURIComponent(url.password),
    database: decodeURIComponent(url.pathname.slice(1)),
    dateStrings: true,
    bigIntAsNumber: true,
    decimalAsNumber: true,
    multipleStatements: false,
  };
}

function deferred(): Deferred {
  let resolvePromise: (() => void) | undefined;
  const promise = new Promise<void>((resolve) => {
    resolvePromise = resolve;
  });
  return {
    promise,
    resolve() {
      resolvePromise?.();
    },
  };
}

async function writeAfterLock(
  lockAcquired: Promise<void>,
  connection: Connection,
  sql: string,
): Promise<void> {
  await lockAcquired;
  const result = await connection.query<UpsertResult>(sql);
  assert.equal(result.affectedRows, 1);
}

function requiredThreadIds(...connections: Connection[]): number[] {
  return connections.map((connection) => {
    assert.equal(typeof connection.threadId, "number");
    return connection.threadId as number;
  });
}

async function waitForBlockedWriters(
  observer: Connection,
  writerIds: readonly number[],
): Promise<string[]> {
  for (let attempt = 0; attempt < 200; attempt += 1) {
    const rows = await observer.query<ProcessRow[]>(`
      SELECT ID AS id, STATE AS state, INFO AS info
      FROM information_schema.PROCESSLIST
      WHERE ID IN (?, ?)
      ORDER BY ID
    `, [...writerIds]);
    if (
      rows.length === writerIds.length &&
      rows.every((row) => row.info?.startsWith("UPDATE piwigo_") === true) &&
      rows.every((row) => row.state?.toLowerCase().includes("waiting") === true)
    ) {
      return rows.map((row) => row.state!);
    }
    await new Promise<void>((resolve) => setTimeout(resolve, 25));
  }
  throw new Error("both mixed-engine writers did not block behind the global read lock");
}

function singleConnectionFactory(
  expectedUrl: string,
  connection: Connection,
  hooks: QueryHooks,
): MariaDbConnectionFactory {
  let connected = false;
  return {
    async connect(connectionUrl) {
      assert.equal(connectionUrl, expectedUrl);
      assert.equal(connected, false, "reader must use exactly one physical connection");
      connected = true;
      return sessionFor(connection, hooks);
    },
  };
}

function sessionFor(connection: Connection, hooks: QueryHooks): MariaDbSession {
  return {
    async query<Row extends Record<string, unknown>>(
      sqlInput: string,
      values: readonly QueryValue[] = [],
    ): Promise<Row[]> {
      const sql = sqlInput.replace(/\s+/gu, " ").trim();
      try {
        await hooks.before?.(sql);
        const result: unknown = await connection.query(sqlInput, [...values]);
        await hooks.after?.(sql);
        if (Array.isArray(result)) return result as Row[];
        return [];
      } catch (error) {
        await hooks.failed?.(sql);
        throw error;
      }
    },
    async end() {
      await connection.end();
    },
    destroy() {
      connection.destroy();
    },
  };
}

async function scalar(connection: Connection, sql: string): Promise<string> {
  const rows = await connection.query<ValueRow[]>(sql);
  assert.equal(rows.length, 1);
  assert.equal(typeof rows[0]?.value, "string");
  return rows[0]!.value;
}
