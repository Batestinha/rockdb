import { describe, expect, it } from "vitest";
import {
  PiwigoMariaDbSourceReader,
  type MariaDbConnectionFactory,
  type MariaDbSession,
} from "../src/piwigo-mariadb-source-reader.js";

const CONNECTION_URL = "mariadb://snapshot:private@127.0.0.1:3306/piwigo_clone";

const TABLES: Record<string, { engine: string; columns: string[] }> = {
  piwigo_users: { engine: "MyISAM", columns: ["id", "username", "mail_address"] },
  piwigo_user_infos: {
    engine: "MyISAM",
    columns: ["user_id", "status", "registration_date", "level"],
  },
  piwigo_groups: { engine: "MyISAM", columns: ["id", "name", "is_default"] },
  piwigo_user_group: { engine: "MyISAM", columns: ["user_id", "group_id"] },
  piwigo_user_access: { engine: "MyISAM", columns: ["user_id", "cat_id"] },
  piwigo_group_access: { engine: "MyISAM", columns: ["group_id", "cat_id"] },
  piwigo_categories: {
    engine: "MyISAM",
    columns: ["id", "id_uppercat", "uppercats", "status", "visible", "community_user"],
  },
  piwigo_config: { engine: "MyISAM", columns: ["param", "value"] },
  piwigo_community_permissions: {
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
  piwigo_community_delete_grants: {
    engine: "MyISAM",
    columns: ["owner_user_id", "grantee_user_id", "granted_on", "accepted_on"],
  },
  piwigo_images: {
    engine: "MyISAM",
    columns: ["id", "added_by", "storage_category_id", "level"],
  },
  piwigo_image_category: {
    engine: "MyISAM",
    columns: ["image_id", "category_id"],
  },
  piwigo_plugins: { engine: "MyISAM", columns: ["id", "state", "version"] },
  piwigo_wabp_whatsapp_links: {
    engine: "InnoDB",
    columns: ["user_id", "scope_id", "whatsapp_jid", "linked_on", "last_used_on"],
  },
  piwigo_wabp_whatsapp_accounts: {
    engine: "InnoDB",
    columns: ["user_id", "created_on", "password_setup_on"],
  },
};

interface Call {
  sql: string;
  values: readonly unknown[];
}

class FakeSession implements MariaDbSession {
  readonly calls: Call[] = [];
  ended = 0;
  destroyed = 0;
  failPattern: RegExp | undefined;

  async query<Row extends Record<string, unknown>>(
    sqlInput: string,
    values: readonly (string | number | boolean | null)[] = [],
  ): Promise<Row[]> {
    const sql = sqlInput.replace(/\s+/gu, " ").trim();
    this.calls.push({ sql, values });
    if (this.failPattern?.test(sql)) throw new Error("canary-secret raw database failure");
    if (sql.includes("information_schema.COLUMNS")) {
      return Object.entries(TABLES).flatMap(([tableName, table]) =>
        table.columns.map((columnName) => ({
          tableName,
          engine: table.engine,
          columnName,
        })),
      ) as Row[];
    }
    if (sql.includes("CONVERT_TZ('2001-01-01")) {
      return [{ available: 1 }] as Row[];
    }
    if (sql.includes("FROM `piwigo_users`")) {
      return [{ id: 4, username: "private-user", mailAddress: "private@example.test" }] as Row[];
    }
    if (sql.includes("FROM `piwigo_user_infos`")) {
      return [{
        userId: 4,
        status: "normal",
        registrationDate: "2026-08-01T10:00:00Z",
        level: 0,
      }] as Row[];
    }
    if (sql.includes("FROM `piwigo_categories`")) {
      return [{
        id: 1,
        parentId: null,
        upperCategoryIds: "1",
        status: "public",
        visible: "true",
        communityOwnerUserId: 4,
      }] as Row[];
    }
    if (sql.includes("FROM `piwigo_community_permissions`")) {
      return [{
        id: 1,
        type: "any_registered_user",
        groupId: null,
        userId: null,
        categoryId: 1,
        userAlbum: "false",
        recursive: "true",
        createSubcategories: "true",
        moderated: "false",
        nbPhotos: -1,
        storageMegabytes: null,
      }] as Row[];
    }
    if (sql.includes("FROM `piwigo_community_delete_grants`")) {
      return [{
        ownerUserId: 4,
        granteeUserId: 4,
        grantedOn: 1_753_000_000,
        acceptedOn: null,
      }] as Row[];
    }
    if (sql.includes("FROM `piwigo_wabp_whatsapp_links`")) {
      return [{
        userId: 4,
        scopeId: "scope-one",
        whatsappJid: "351900000000@c.us",
        linkedOn: "2026-08-01T11:00:00Z",
        lastUsedOn: null,
      }] as Row[];
    }
    if (sql.includes("FROM `piwigo_plugins`")) {
      return [{ id: "community", state: "active", version: "16.f" }] as Row[];
    }
    if (sql.includes("FROM `piwigo_config`")) {
      return [
        { param: "allow_user_registration", value: "true" },
        {
          param: "community",
          value:
            'a:2:{s:11:"user_albums";b:0;s:18:"user_albums_parent";N;}',
        },
        { param: "local_admin_approval_registration_open", value: "true" },
      ] as Row[];
    }
    return [];
  }

  async end(): Promise<void> {
    this.ended += 1;
  }

  destroy(): void {
    this.destroyed += 1;
  }
}

function factory(session: FakeSession): MariaDbConnectionFactory & { connections: string[] } {
  const connections: string[] = [];
  return {
    connections,
    async connect(connectionUrl) {
      connections.push(connectionUrl);
      return session;
    },
  };
}

function reader(session: FakeSession) {
  return new PiwigoMariaDbSourceReader({
    connectionUrl: CONNECTION_URL,
    tablePrefix: "piwigo_",
    sourceTimeZone: "Europe/Lisbon",
    connectionFactory: factory(session),
  });
}

describe("frozen Piwigo MariaDB source reader", () => {
  it("holds one global read lock over the mixed-engine snapshot", async () => {
    const session = new FakeSession();
    const source = await reader(session).readFrozenSourceRows() as Record<string, unknown>;

    expect(session.calls.slice(0, 3).map((call) => call.sql)).toEqual([
      "FLUSH TABLES WITH READ LOCK",
      "SET TRANSACTION ISOLATION LEVEL REPEATABLE READ",
      "START TRANSACTION WITH CONSISTENT SNAPSHOT, READ ONLY",
    ]);
    expect(session.calls.slice(-2).map((call) => call.sql)).toEqual([
      "COMMIT",
      "UNLOCK TABLES",
    ]);
    expect(session.ended).toBe(1);
    expect(session.destroyed).toBe(0);
    expect(source).toMatchObject({
      users: [{ id: 4, username: "private-user" }],
      categories: [{ upperCategoryIds: [1], visible: true }],
      communityConfiguration: {
        userAlbumsEnabled: false,
        userAlbumsParentCategoryId: null,
      },
      registrationPolicy: {
        allowUserRegistration: true,
        localAdminApprovalRegistrationOpen: true,
      },
      finalizedWabpLinks: [{ whatsappJid: "351900000000@c.us" }],
    });
  });

  it("rolls back, unlocks, and emits only a static error on a read failure", async () => {
    const session = new FakeSession();
    session.failPattern = /FROM `piwigo_categories`/u;
    await expect(reader(session).readFrozenSourceRows()).rejects.toMatchObject({
      code: "source_read_failed",
      message: "the frozen Piwigo MariaDB source could not be read",
    });
    expect(session.calls.slice(-2).map((call) => call.sql)).toEqual([
      "ROLLBACK",
      "UNLOCK TABLES",
    ]);
    expect(session.ended).toBe(1);
  });

  it("does not fall back when the export account lacks the global read lock", async () => {
    const session = new FakeSession();
    session.failPattern = /FLUSH TABLES WITH READ LOCK/u;
    const error = await reader(session).readFrozenSourceRows().catch((caught: unknown) => caught);
    expect(String((error as Error).message)).not.toContain("canary-secret");
    expect(session.calls.map((call) => call.sql)).toEqual(["FLUSH TABLES WITH READ LOCK"]);
    expect(session.ended).toBe(1);
  });

  it("rejects identifier injection before connecting and never selects forbidden columns", async () => {
    const session = new FakeSession();
    const connectionFactory = factory(session);
    expect(() => new PiwigoMariaDbSourceReader({
      connectionUrl: CONNECTION_URL,
      tablePrefix: "piwigo_; DROP TABLE users",
      sourceTimeZone: "Europe/Lisbon",
      connectionFactory,
    })).toThrow();
    expect(connectionFactory.connections).toEqual([]);
    expect(() => new PiwigoMariaDbSourceReader({
      connectionUrl: "mariadb://snapshot@127.0.0.1:3306/piwigo_clone",
      tablePrefix: "piwigo_",
      sourceTimeZone: "Europe/Lisbon",
      connectionFactory,
    })).toThrow(/credentialed MariaDB/u);
    expect(() => new PiwigoMariaDbSourceReader({
      connectionUrl: "mariadb://snapshot:private@db.example.test:3306/piwigo_clone",
      tablePrefix: "piwigo_",
      sourceTimeZone: "Europe/Lisbon",
      connectionFactory,
    })).toThrow(/isolated loopback clone/u);

    await reader(session).readFrozenSourceRows();
    const sourceSql = session.calls.map((call) => call.sql).join("\n");
    expect(sourceSql).not.toMatch(/SELECT\s+\*/u);
    expect(sourceSql).not.toMatch(/\busers\.password\b|SELECT\s+password\b/u);
    expect(sourceSql).not.toContain("activation_key");
    expect(sourceSql).not.toContain("login_code");
  });

  it("fails closed when the fixed storage-engine contract drifts", async () => {
    const session = new FakeSession();
    const originalQuery = session.query.bind(session);
    session.query = async <Row extends Record<string, unknown>>(
      sql: string,
      values: readonly (string | number | boolean | null)[] = [],
    ): Promise<Row[]> => {
      const rows = await originalQuery<Row>(sql, values);
      if (sql.includes("information_schema.COLUMNS")) {
        return rows.map((row) =>
          row.tableName === "piwigo_users" ? { ...row, engine: "InnoDB" } : row
        );
      }
      return rows;
    };
    await expect(reader(session).readFrozenSourceRows()).rejects.toMatchObject({
      code: "source_read_failed",
    });
    expect(session.calls.map((call) => call.sql)).toContain("ROLLBACK");
    expect(session.calls.map((call) => call.sql)).toContain("UNLOCK TABLES");
  });
});
