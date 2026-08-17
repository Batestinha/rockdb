import mariadb from "mariadb";
import { z } from "zod";
import type { PiwigoSourceSnapshotReader } from "./piwigo-source-snapshot.js";

const MAX_ROWS_PER_QUERY = 1_000_000;
const TablePrefixSchema = z.string().regex(/^[A-Za-z][A-Za-z0-9_]{0,63}$/u);
const SourceTimeZoneSchema = z
  .string()
  .min(1)
  .max(100)
  .regex(/^[A-Za-z0-9_+:-]+(?:\/[A-Za-z0-9_+:-]+)*$/u);

type QueryValue = string | number | boolean | null;

export interface MariaDbSession {
  query<Row extends Record<string, unknown>>(
    sql: string,
    values?: readonly QueryValue[],
  ): Promise<Row[]>;
  end(): Promise<void>;
  destroy(): void;
}

export interface MariaDbConnectionFactory {
  connect(connectionUrl: string): Promise<MariaDbSession>;
}

export interface PiwigoMariaDbSourceReaderOptions {
  connectionUrl: string;
  tablePrefix: string;
  sourceTimeZone: string;
  connectionFactory?: MariaDbConnectionFactory;
}

export class PiwigoMariaDbSourceReaderError extends Error {
  override readonly name = "PiwigoMariaDbSourceReaderError";

  constructor(readonly code: string, message: string) {
    super(message);
  }
}

const defaultConnectionFactory: MariaDbConnectionFactory = {
  async connect(connectionUrl) {
    const connection = await mariadb.createConnection(connectionOptions(connectionUrl));
    return {
      async query<Row extends Record<string, unknown>>(
        sql: string,
        values: readonly QueryValue[] = [],
      ): Promise<Row[]> {
        const result = await connection.query(sql, [...values]);
        return Array.isArray(result) ? result as Row[] : [];
      },
      async end() {
        await connection.end();
      },
      destroy() {
        connection.destroy();
      },
    };
  },
};

interface TableContract {
  suffix: string;
  engine: "MyISAM" | "InnoDB";
  columns: readonly string[];
}

const TABLE_CONTRACTS: readonly TableContract[] = [
  { suffix: "users", engine: "MyISAM", columns: ["id", "username", "mail_address"] },
  {
    suffix: "user_infos",
    engine: "MyISAM",
    columns: ["user_id", "status", "registration_date", "level"],
  },
  { suffix: "groups", engine: "MyISAM", columns: ["id", "name", "is_default"] },
  { suffix: "user_group", engine: "MyISAM", columns: ["user_id", "group_id"] },
  { suffix: "user_access", engine: "MyISAM", columns: ["user_id", "cat_id"] },
  { suffix: "group_access", engine: "MyISAM", columns: ["group_id", "cat_id"] },
  {
    suffix: "categories",
    engine: "MyISAM",
    columns: ["id", "id_uppercat", "uppercats", "status", "visible", "community_user"],
  },
  { suffix: "config", engine: "MyISAM", columns: ["param", "value"] },
  {
    suffix: "community_permissions",
    engine: "MyISAM",
    columns: [
      "id",
      "type",
      "group_id",
      "user_id",
      "category_id",
      "user_album",
      "recursive",
      "create_subcategories",
      "moderated",
      "nb_photos",
      "storage",
    ],
  },
  {
    suffix: "community_delete_grants",
    engine: "MyISAM",
    columns: ["owner_user_id", "grantee_user_id", "granted_on", "accepted_on"],
  },
  {
    suffix: "images",
    engine: "MyISAM",
    columns: ["id", "added_by", "storage_category_id", "level"],
  },
  {
    suffix: "image_category",
    engine: "MyISAM",
    columns: ["image_id", "category_id"],
  },
  { suffix: "plugins", engine: "MyISAM", columns: ["id", "state", "version"] },
  {
    suffix: "wabp_whatsapp_links",
    engine: "InnoDB",
    columns: ["user_id", "scope_id", "whatsapp_jid", "linked_on", "last_used_on"],
  },
  {
    suffix: "wabp_whatsapp_accounts",
    engine: "InnoDB",
    columns: ["user_id", "created_on", "password_setup_on"],
  },
] as const;

export class PiwigoMariaDbSourceReader implements PiwigoSourceSnapshotReader {
  private readonly connectionUrl: string;
  private readonly tablePrefix: string;
  private readonly sourceTimeZone: string;
  private readonly connectionFactory: MariaDbConnectionFactory;

  constructor(options: PiwigoMariaDbSourceReaderOptions) {
    this.connectionUrl = parseConnectionUrl(options.connectionUrl);
    this.tablePrefix = TablePrefixSchema.parse(options.tablePrefix);
    this.sourceTimeZone = SourceTimeZoneSchema.parse(options.sourceTimeZone);
    this.connectionFactory = options.connectionFactory ?? defaultConnectionFactory;
  }

  async readFrozenSourceRows(): Promise<unknown> {
    let session: MariaDbSession | undefined;
    let locked = false;
    let transactionOpen = false;
    let closed = false;
    try {
      session = await this.connectionFactory.connect(this.connectionUrl);
      await session.query("FLUSH TABLES WITH READ LOCK");
      locked = true;
      await session.query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ");
      await session.query("START TRANSACTION WITH CONSISTENT SNAPSHOT, READ ONLY");
      transactionOpen = true;

      await assertSchemaContract(session, this.tablePrefix);
      await assertTimeZoneAvailable(session, this.sourceTimeZone);
      const rows = await readAllRows(session, this.tablePrefix, this.sourceTimeZone);

      await session.query("COMMIT");
      transactionOpen = false;
      await session.query("UNLOCK TABLES");
      locked = false;
      await session.end();
      closed = true;
      return rows;
    } catch {
      if (session && transactionOpen) {
        await session.query("ROLLBACK").catch(() => undefined);
      }
      if (session && locked) {
        await session.query("UNLOCK TABLES").catch(() => undefined);
      }
      if (session && !closed) {
        await session.end().catch(() => session?.destroy());
      }
      throw new PiwigoMariaDbSourceReaderError(
        "source_read_failed",
        "the frozen Piwigo MariaDB source could not be read",
      );
    }
  }
}

function connectionOptions(connectionUrl: string): mariadb.ConnectionConfig {
  const parsed = new URL(connectionUrl);
  return {
    host: parsed.hostname,
    port: parsed.port === "" ? 3306 : Number(parsed.port),
    user: decodeURIComponent(parsed.username),
    password: decodeURIComponent(parsed.password),
    database: decodeURIComponent(parsed.pathname.slice(1)),
    connectTimeout: 10_000,
    socketTimeout: 120_000,
    queryTimeout: 60_000,
    dateStrings: true,
    bigIntAsNumber: true,
    decimalAsNumber: true,
    multipleStatements: false,
  };
}

function parseConnectionUrl(value: string): string {
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    throw new PiwigoMariaDbSourceReaderError(
      "invalid_connection_url",
      "an explicit MariaDB connection URL is required",
    );
  }
  if (
    parsed.protocol !== "mariadb:" ||
    parsed.username === "" ||
    parsed.password === "" ||
    parsed.hostname === "" ||
    parsed.pathname.length <= 1 ||
    parsed.search !== "" ||
    parsed.hash !== ""
  ) {
    throw new PiwigoMariaDbSourceReaderError(
      "invalid_connection_url",
      "an explicit credentialed MariaDB database URL is required",
    );
  }
  if (!new Set(["localhost", "127.0.0.1", "[::1]"]).has(parsed.hostname)) {
    throw new PiwigoMariaDbSourceReaderError(
      "invalid_connection_url",
      "the MariaDB source must be an isolated loopback clone",
    );
  }
  if (parsed.port !== "" && (!/^\d{1,5}$/u.test(parsed.port) || Number(parsed.port) > 65_535)) {
    throw new PiwigoMariaDbSourceReaderError(
      "invalid_connection_url",
      "the MariaDB connection URL has an invalid port",
    );
  }
  if (parsed.pathname.slice(1).includes("/")) {
    throw new PiwigoMariaDbSourceReaderError(
      "invalid_connection_url",
      "the MariaDB connection URL must name exactly one database",
    );
  }
  return value;
}

function tableName(prefix: string, suffix: string): string {
  return `${prefix}${suffix}`;
}

function quotedTable(prefix: string, suffix: string): string {
  return `\`${tableName(prefix, suffix)}\``;
}

async function assertSchemaContract(session: MariaDbSession, prefix: string): Promise<void> {
  const names = TABLE_CONTRACTS.map((contract) => tableName(prefix, contract.suffix));
  const placeholders = names.map(() => "?").join(", ");
  const rows = await boundedQuery<{
    tableName: unknown;
    engine: unknown;
    columnName: unknown;
  }>(session, `
    SELECT
      columns.TABLE_NAME AS tableName,
      tables.ENGINE AS engine,
      columns.COLUMN_NAME AS columnName
    FROM information_schema.COLUMNS AS columns
    JOIN information_schema.TABLES AS tables
      ON tables.TABLE_SCHEMA = columns.TABLE_SCHEMA
     AND tables.TABLE_NAME = columns.TABLE_NAME
    WHERE columns.TABLE_SCHEMA = DATABASE()
      AND columns.TABLE_NAME IN (${placeholders})
    ORDER BY columns.TABLE_NAME, columns.ORDINAL_POSITION
  `, names);

  const columnsByTable = new Map<string, { engine: string; columns: Set<string> }>();
  for (const row of rows) {
    const name = requiredString(row.tableName);
    const engine = requiredString(row.engine);
    const column = requiredString(row.columnName);
    const current = columnsByTable.get(name) ?? { engine, columns: new Set<string>() };
    if (current.engine !== engine) throw new Error("inconsistent table engine");
    current.columns.add(column);
    columnsByTable.set(name, current);
  }
  for (const contract of TABLE_CONTRACTS) {
    const name = tableName(prefix, contract.suffix);
    const actual = columnsByTable.get(name);
    if (
      !actual ||
      actual.engine.toLowerCase() !== contract.engine.toLowerCase() ||
      contract.columns.some((column) => !actual.columns.has(column))
    ) {
      throw new Error("Piwigo schema contract mismatch");
    }
  }
}

async function assertTimeZoneAvailable(
  session: MariaDbSession,
  sourceTimeZone: string,
): Promise<void> {
  const rows = await boundedQuery<{ available: unknown }>(session, `
    SELECT CONVERT_TZ('2001-01-01 00:00:00', ?, '+00:00') IS NOT NULL
      AS available
  `, [sourceTimeZone]);
  if (rows.length !== 1 || rows[0]?.available !== 1) {
    throw new Error("MariaDB time-zone conversion is unavailable");
  }
}

async function readAllRows(
  session: MariaDbSession,
  prefix: string,
  sourceTimeZone: string,
): Promise<Record<string, unknown>> {
  const users = await boundedQuery<Record<string, unknown>>(session, `
    SELECT id, username, mail_address AS mailAddress
    FROM ${quotedTable(prefix, "users")}
    ORDER BY id
  `);
  const userInfos = await boundedQuery<Record<string, unknown>>(session, `
    SELECT
      user_id AS userId,
      status,
      DATE_FORMAT(CONVERT_TZ(registration_date, ?, '+00:00'),
                  '%Y-%m-%dT%H:%i:%sZ') AS registrationDate,
      level
    FROM ${quotedTable(prefix, "user_infos")}
    ORDER BY user_id
  `, [sourceTimeZone]);
  const groups = await boundedQuery<Record<string, unknown>>(session, `
    SELECT id, name, is_default AS isDefault
    FROM ${quotedTable(prefix, "groups")}
    ORDER BY id
  `);
  const userGroups = await boundedQuery<Record<string, unknown>>(session, `
    SELECT user_id AS userId, group_id AS groupId
    FROM ${quotedTable(prefix, "user_group")}
    ORDER BY user_id, group_id
  `);
  const userCategoryAccess = await boundedQuery<Record<string, unknown>>(session, `
    SELECT user_id AS userId, cat_id AS categoryId
    FROM ${quotedTable(prefix, "user_access")}
    ORDER BY user_id, cat_id
  `);
  const groupCategoryAccess = await boundedQuery<Record<string, unknown>>(session, `
    SELECT group_id AS groupId, cat_id AS categoryId
    FROM ${quotedTable(prefix, "group_access")}
    ORDER BY group_id, cat_id
  `);
  const categories = await boundedQuery<Record<string, unknown>>(session, `
    SELECT
      id,
      id_uppercat AS parentId,
      uppercats AS upperCategoryIds,
      status,
      visible,
      community_user AS communityOwnerUserId
    FROM ${quotedTable(prefix, "categories")}
    ORDER BY id
  `);
  const communityPermissions = await boundedQuery<Record<string, unknown>>(session, `
    SELECT
      id,
      type,
      group_id AS groupId,
      user_id AS userId,
      category_id AS categoryId,
      user_album AS userAlbum,
      \`recursive\` AS \`recursive\`,
      create_subcategories AS createSubcategories,
      moderated,
      nb_photos AS nbPhotos,
      storage AS storageMegabytes
    FROM ${quotedTable(prefix, "community_permissions")}
    ORDER BY id
  `);
  const communityDeleteGrants = await boundedQuery<Record<string, unknown>>(session, `
    SELECT
      owner_user_id AS ownerUserId,
      grantee_user_id AS granteeUserId,
      granted_on AS grantedOn,
      accepted_on AS acceptedOn
    FROM ${quotedTable(prefix, "community_delete_grants")}
    ORDER BY owner_user_id, grantee_user_id
  `);
  const mediaItems = await boundedQuery<Record<string, unknown>>(session, `
    SELECT
      id AS imageId,
      added_by AS addedByUserId,
      storage_category_id AS storageCategoryId,
      level AS privacyLevel
    FROM ${quotedTable(prefix, "images")}
    ORDER BY id
  `);
  const mediaCategoryMemberships = await boundedQuery<Record<string, unknown>>(session, `
    SELECT image_id AS imageId, category_id AS categoryId
    FROM ${quotedTable(prefix, "image_category")}
    ORDER BY image_id, category_id
  `);
  const finalizedWabpLinks = await boundedQuery<Record<string, unknown>>(session, `
    SELECT
      user_id AS userId,
      scope_id AS scopeId,
      whatsapp_jid AS whatsappJid,
      DATE_FORMAT(CONVERT_TZ(linked_on, ?, '+00:00'),
                  '%Y-%m-%dT%H:%i:%sZ') AS linkedOn,
      CASE WHEN last_used_on IS NULL THEN NULL ELSE
        DATE_FORMAT(CONVERT_TZ(last_used_on, ?, '+00:00'),
                    '%Y-%m-%dT%H:%i:%sZ')
      END AS lastUsedOn
    FROM ${quotedTable(prefix, "wabp_whatsapp_links")}
    ORDER BY user_id, scope_id, whatsapp_jid
  `, [sourceTimeZone, sourceTimeZone]);
  const wabpAccountMarkers = await boundedQuery<Record<string, unknown>>(session, `
    SELECT
      user_id AS userId,
      DATE_FORMAT(CONVERT_TZ(created_on, ?, '+00:00'),
                  '%Y-%m-%dT%H:%i:%sZ') AS createdOn,
      CASE WHEN password_setup_on IS NULL THEN NULL ELSE
        DATE_FORMAT(CONVERT_TZ(password_setup_on, ?, '+00:00'),
                    '%Y-%m-%dT%H:%i:%sZ')
      END AS passwordSetupOn
    FROM ${quotedTable(prefix, "wabp_whatsapp_accounts")}
    ORDER BY user_id
  `, [sourceTimeZone, sourceTimeZone]);
  const plugins = await boundedQuery<Record<string, unknown>>(session, `
    SELECT id, state, version
    FROM ${quotedTable(prefix, "plugins")}
    ORDER BY id
  `);
  const configRows = await boundedQuery<{ param: unknown; value: unknown }>(session, `
    SELECT param, value
    FROM ${quotedTable(prefix, "config")}
    WHERE param IN ('community', 'allow_user_registration',
                    'local_admin_approval_registration_open')
    ORDER BY param
  `);

  const config = new Map(
    configRows.map((row) => [requiredString(row.param), requiredString(row.value)]),
  );
  if (config.size !== 3) throw new Error("required Piwigo configuration is missing");

  return {
    users: users.map((row) => ({
      id: requiredNumber(row.id),
      username: requiredString(row.username),
      mailAddress: nullableString(row.mailAddress),
    })),
    userInfos: userInfos.map((row) => ({
      userId: requiredNumber(row.userId),
      status: requiredString(row.status),
      registrationDate: nullableString(row.registrationDate),
      level: requiredNumber(row.level),
    })),
    groups: groups.map((row) => ({
      id: requiredNumber(row.id),
      name: requiredString(row.name),
      isDefault: exactBoolean(row.isDefault),
    })),
    userGroups: userGroups.map((row) => ({
      userId: requiredNumber(row.userId),
      groupId: requiredNumber(row.groupId),
    })),
    userCategoryAccess: userCategoryAccess.map((row) => ({
      userId: requiredNumber(row.userId),
      categoryId: requiredNumber(row.categoryId),
    })),
    groupCategoryAccess: groupCategoryAccess.map((row) => ({
      groupId: requiredNumber(row.groupId),
      categoryId: requiredNumber(row.categoryId),
    })),
    categories: categories.map((row) => ({
      id: requiredNumber(row.id),
      parentId: nullableNumber(row.parentId),
      upperCategoryIds: parseIntegerList(row.upperCategoryIds),
      status: requiredString(row.status),
      visible: exactBoolean(row.visible),
      communityOwnerUserId: nullableNumber(row.communityOwnerUserId),
    })),
    communityConfiguration: parseCommunityConfiguration(config.get("community")!),
    communityPermissions: communityPermissions.map((row) => ({
      id: requiredNumber(row.id),
      type: requiredString(row.type),
      groupId: nullableNumber(row.groupId),
      userId: nullableNumber(row.userId),
      categoryId: nullableNumber(row.categoryId),
      userAlbum: exactBoolean(row.userAlbum),
      recursive: exactBoolean(row.recursive),
      createSubcategories: exactBoolean(row.createSubcategories),
      moderated: exactBoolean(row.moderated),
      nbPhotos: nullableNumber(row.nbPhotos),
      storageMegabytes: nullableNumber(row.storageMegabytes),
    })),
    communityDeleteGrants: communityDeleteGrants.map((row) => ({
      ownerUserId: requiredNumber(row.ownerUserId),
      granteeUserId: requiredNumber(row.granteeUserId),
      grantedOn: unixSecond(row.grantedOn),
      acceptedOn: nullableUnixSecond(row.acceptedOn),
    })),
    mediaItems: mediaItems.map((row) => ({
      imageId: requiredNumber(row.imageId),
      addedByUserId: requiredNumber(row.addedByUserId),
      storageCategoryId: nullableNumber(row.storageCategoryId),
      privacyLevel: requiredNumber(row.privacyLevel),
    })),
    mediaCategoryMemberships: mediaCategoryMemberships.map((row) => ({
      imageId: requiredNumber(row.imageId),
      categoryId: requiredNumber(row.categoryId),
    })),
    finalizedWabpLinks: finalizedWabpLinks.map((row) => ({
      userId: requiredNumber(row.userId),
      scopeId: requiredString(row.scopeId),
      whatsappJid: requiredString(row.whatsappJid),
      linkedOn: requiredString(row.linkedOn),
      lastUsedOn: nullableString(row.lastUsedOn),
    })),
    wabpAccountMarkers: wabpAccountMarkers.map((row) => ({
      userId: requiredNumber(row.userId),
      createdOn: requiredString(row.createdOn),
      passwordSetupOn: nullableString(row.passwordSetupOn),
    })),
    plugins: plugins.map((row) => ({
      id: requiredString(row.id),
      state: requiredString(row.state),
      version: requiredString(row.version),
    })),
    registrationPolicy: {
      allowUserRegistration: configBoolean(config.get("allow_user_registration")!),
      localAdminApprovalRegistrationOpen: configBoolean(
        config.get("local_admin_approval_registration_open")!,
      ),
    },
  };
}

async function boundedQuery<Row extends Record<string, unknown>>(
  session: MariaDbSession,
  sql: string,
  values: readonly QueryValue[] = [],
): Promise<Row[]> {
  const rows = await session.query<Row>(sql, values);
  if (!Array.isArray(rows) || rows.length > MAX_ROWS_PER_QUERY) {
    throw new Error("MariaDB source row limit exceeded");
  }
  return rows;
}

function requiredString(value: unknown): string {
  if (typeof value !== "string") throw new Error("expected source string");
  return value;
}

function nullableString(value: unknown): string | null {
  return value === null ? null : requiredString(value);
}

function requiredNumber(value: unknown): number {
  const numeric = typeof value === "number" ? value : Number(value);
  if (!Number.isSafeInteger(numeric)) throw new Error("expected safe source integer");
  return numeric;
}

function nullableNumber(value: unknown): number | null {
  return value === null ? null : requiredNumber(value);
}

function exactBoolean(value: unknown): boolean {
  if (value === true || value === 1 || value === "1" || value === "true") return true;
  if (value === false || value === 0 || value === "0" || value === "false") return false;
  throw new Error("expected exact source boolean");
}

function configBoolean(value: string): boolean {
  if (value === "true") return true;
  if (value === "false") return false;
  throw new Error("expected exact Piwigo boolean configuration");
}

function parseIntegerList(value: unknown): number[] {
  const source = requiredString(value);
  if (!/^\d+(?:,\d+)*$/u.test(source)) throw new Error("invalid source integer list");
  return source.split(",").map(requiredNumber);
}

function unixSecond(value: unknown): string {
  const seconds = requiredNumber(value);
  const milliseconds = seconds * 1_000;
  if (!Number.isSafeInteger(milliseconds)) throw new Error("invalid source epoch");
  const date = new Date(milliseconds);
  if (!Number.isFinite(date.getTime())) throw new Error("invalid source epoch");
  return date.toISOString().replace(/\.000Z$/u, "Z");
}

function nullableUnixSecond(value: unknown): string | null {
  return value === null ? null : unixSecond(value);
}

function parseCommunityConfiguration(serialized: string): {
  userAlbumsEnabled: boolean;
  userAlbumsParentCategoryId: number | null;
} {
  if (Buffer.byteLength(serialized, "utf8") > 2_048) {
    throw new Error("Community configuration is too large");
  }
  const parser = new BoundedPhpConfigurationParser(serialized);
  const entries = parser.parseArray();
  parser.assertFinished();
  const allowed = new Set(["user_albums", "user_albums_parent"]);
  if ([...entries.keys()].some((key) => !allowed.has(key))) {
    throw new Error("unexpected Community configuration key");
  }
  const enabled = entries.get("user_albums");
  if (typeof enabled !== "boolean") {
    throw new Error("Community user_albums must be boolean");
  }
  const parentValue = entries.get("user_albums_parent");
  const parent = parentValue === undefined || parentValue === null
    ? null
    : typeof parentValue === "number"
      ? parentValue
      : typeof parentValue === "string" && /^\d+$/u.test(parentValue)
        ? Number(parentValue)
        : Number.NaN;
  if (parent !== null && (!Number.isSafeInteger(parent) || parent <= 0)) {
    throw new Error("Community user-album parent is invalid");
  }
  return { userAlbumsEnabled: enabled, userAlbumsParentCategoryId: parent };
}

class BoundedPhpConfigurationParser {
  private offset = 0;

  constructor(private readonly source: string) {}

  parseArray(): Map<string, boolean | number | string | null> {
    this.expect("a:");
    const count = this.integerUntil(":");
    if (count < 1 || count > 2) throw new Error("invalid Community configuration entry count");
    this.expect("{");
    const entries = new Map<string, boolean | number | string | null>();
    for (let index = 0; index < count; index += 1) {
      const key = this.phpString();
      if (entries.has(key)) throw new Error("duplicate Community configuration key");
      entries.set(key, this.scalar());
    }
    this.expect("}");
    return entries;
  }

  assertFinished(): void {
    if (this.offset !== this.source.length) throw new Error("trailing Community configuration");
  }

  private scalar(): boolean | number | string | null {
    if (this.source.startsWith("b:", this.offset)) {
      this.offset += 2;
      const value = this.take(1);
      this.expect(";");
      if (value === "0") return false;
      if (value === "1") return true;
      throw new Error("invalid serialized boolean");
    }
    if (this.source.startsWith("i:", this.offset)) {
      this.offset += 2;
      return this.integerUntil(";");
    }
    if (this.source.startsWith("s:", this.offset)) return this.phpString();
    if (this.source.startsWith("N;", this.offset)) {
      this.offset += 2;
      return null;
    }
    throw new Error("unsupported Community configuration value");
  }

  private phpString(): string {
    this.expect("s:");
    const byteLength = this.integerUntil(":");
    if (byteLength < 0 || byteLength > 1_024) throw new Error("invalid serialized string size");
    this.expect("\"");
    const start = this.offset;
    let end = start;
    while (end <= this.source.length) {
      const candidate = this.source.slice(start, end);
      const bytes = Buffer.byteLength(candidate, "utf8");
      if (bytes === byteLength) break;
      if (bytes > byteLength) throw new Error("serialized string byte length mismatch");
      end += 1;
    }
    const value = this.source.slice(start, end);
    if (Buffer.byteLength(value, "utf8") !== byteLength) {
      throw new Error("serialized string byte length mismatch");
    }
    this.offset = end;
    this.expect("\";");
    return value;
  }

  private integerUntil(delimiter: string): number {
    const end = this.source.indexOf(delimiter, this.offset);
    if (end < this.offset) throw new Error("invalid serialized integer");
    const raw = this.source.slice(this.offset, end);
    if (!/^-?\d+$/u.test(raw)) throw new Error("invalid serialized integer");
    const value = Number(raw);
    if (!Number.isSafeInteger(value)) throw new Error("serialized integer is unsafe");
    this.offset = end + delimiter.length;
    return value;
  }

  private expect(value: string): void {
    if (!this.source.startsWith(value, this.offset)) {
      throw new Error("invalid serialized Community configuration");
    }
    this.offset += value.length;
  }

  private take(length: number): string {
    const value = this.source.slice(this.offset, this.offset + length);
    if (value.length !== length) throw new Error("truncated Community configuration");
    this.offset += length;
    return value;
  }
}
