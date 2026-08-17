import { DatabaseSync } from "node:sqlite";
import { join } from "node:path";
import {
  DrawpileDocumentProvisionAgentResponseSchema,
  canonicalJson,
} from "@topomare/contracts";
import { z } from "zod";
import { sha256Hex, type VerifiedCommandIdentity } from "./identity.js";
import { NativeProvisionRequestSchema } from "./native-contract.js";
import { ensurePrivateDirectory, preparePrivateStateFile } from "./private-files.js";

const StoredRowSchema = z
  .object({
    idempotency_key: z.string(),
    command_topic: z.enum([
      "drawpile.document.provision",
      "drawpile.route_layer.create",
    ]),
    payload_sha256: z.string().regex(/^[a-f0-9]{64}$/u),
    identity_sha256: z.string().regex(/^[a-f0-9]{64}$/u),
    identity_json: z.string(),
    state: z.enum(["PENDING", "COMPLETED"]),
    http_status: z.union([z.literal(200), z.literal(409)]).nullable(),
    result_json: z.string().nullable(),
    result_sha256: z.string().regex(/^[a-f0-9]{64}$/u).nullable(),
  })
  .strict();

export interface StoredCommand {
  idempotencyKey: string;
  commandTopic: "drawpile.document.provision" | "drawpile.route_layer.create";
  payloadSha256: string;
  identitySha256: string;
  identityJson: string;
  state: "PENDING" | "COMPLETED";
  httpStatus?: 200 | 409;
  result?: unknown;
}

export interface ProvisionEvidence {
  sessionAlias: string;
  photoLayerId: number;
  backgroundPixelSha256: string;
  adminDescriptionSha256: string;
  bootstrapContractSha256: string;
}

export class IdempotencyConflictError extends Error {
  constructor() {
    super("idempotency key is already bound to another command identity");
  }
}

export class DurableCommandStore {
  readonly #database: DatabaseSync;
  readonly #instanceLock: DatabaseSync;

  private constructor(database: DatabaseSync, instanceLock: DatabaseSync) {
    this.#database = database;
    this.#instanceLock = instanceLock;
  }

  static async open(stateRoot: string): Promise<DurableCommandStore> {
    await ensurePrivateDirectory(stateRoot);
    const lockPath = join(stateRoot, "instance-lock.sqlite");
    const databasePath = join(stateRoot, "commands.sqlite");
    const lockIdentity = await preparePrivateStateFile(lockPath);
    const databaseIdentity = await preparePrivateStateFile(databasePath);
    if (
      lockIdentity.device === databaseIdentity.device &&
      lockIdentity.inode === databaseIdentity.inode
    ) {
      throw new Error("state database and instance lock must be distinct files");
    }

    const instanceLock = new DatabaseSync(lockPath, { allowExtension: false });
    try {
      instanceLock.exec("PRAGMA busy_timeout = 0; PRAGMA trusted_schema = OFF;");
      instanceLock.exec(
        "CREATE TABLE IF NOT EXISTS instance_lock (singleton INTEGER PRIMARY KEY CHECK (singleton = 1)) STRICT",
      );
      instanceLock.exec("PRAGMA locking_mode = EXCLUSIVE; BEGIN EXCLUSIVE;");
    } catch {
      instanceLock.close();
      throw new Error("another Drawpile command-agent instance holds the state root");
    }

    let database: DatabaseSync | undefined;
    try {
      database = new DatabaseSync(databasePath, { allowExtension: false });
      database.exec(`
        PRAGMA busy_timeout = 5000;
        PRAGMA trusted_schema = OFF;
        PRAGMA foreign_keys = ON;
        PRAGMA journal_mode = WAL;
        PRAGMA synchronous = FULL;
        CREATE TABLE IF NOT EXISTS commands (
          idempotency_key TEXT PRIMARY KEY,
          command_topic TEXT NOT NULL CHECK (
            command_topic IN ('drawpile.document.provision', 'drawpile.route_layer.create')
          ),
          payload_sha256 TEXT NOT NULL CHECK (length(payload_sha256) = 64),
          identity_sha256 TEXT NOT NULL CHECK (length(identity_sha256) = 64),
          identity_json TEXT NOT NULL,
          state TEXT NOT NULL CHECK (state IN ('PENDING', 'COMPLETED')),
          http_status INTEGER CHECK (http_status IN (200, 409)),
          result_json TEXT,
          result_sha256 TEXT CHECK (result_sha256 IS NULL OR length(result_sha256) = 64),
          drawing_document_id TEXT NOT NULL,
          drawpile_session_ulid TEXT,
          created_at TEXT NOT NULL,
          completed_at TEXT,
          CHECK (
            (state = 'PENDING' AND http_status IS NULL AND result_json IS NULL
              AND result_sha256 IS NULL AND completed_at IS NULL)
            OR
            (state = 'COMPLETED' AND http_status IS NOT NULL AND result_json IS NOT NULL
              AND result_sha256 IS NOT NULL AND completed_at IS NOT NULL)
          )
        ) STRICT, WITHOUT ROWID;
        CREATE INDEX IF NOT EXISTS commands_provision_evidence
          ON commands (drawing_document_id, drawpile_session_ulid)
          WHERE command_topic = 'drawpile.document.provision' AND state = 'COMPLETED';
      `);
      return new DurableCommandStore(database, instanceLock);
    } catch (error) {
      database?.close();
      instanceLock.exec("ROLLBACK");
      instanceLock.close();
      throw error;
    }
  }

  recordOrLoad(identity: VerifiedCommandIdentity): StoredCommand {
    const existing = this.#select(identity.request.idempotencyKey);
    if (existing) {
      this.#assertIdentity(existing, identity);
      return existing;
    }
    this.#transaction(() => {
      const raced = this.#select(identity.request.idempotencyKey);
      if (raced) {
        this.#assertIdentity(raced, identity);
        return;
      }
      this.#database
        .prepare(
          `INSERT INTO commands (
             idempotency_key, command_topic, payload_sha256, identity_sha256,
             identity_json, state, drawing_document_id, drawpile_session_ulid, created_at
           ) VALUES (?, ?, ?, ?, ?, 'PENDING', ?, ?, ?)`,
        )
        .run(
          identity.request.idempotencyKey,
          identity.request.commandTopic,
          identity.request.payloadSha256,
          identity.identitySha256,
          identity.identityJson,
          identity.request.drawingDocumentId,
          identity.request.commandTopic === "drawpile.route_layer.create"
            ? identity.request.drawpileSessionUlid
            : null,
          new Date().toISOString(),
        );
    });
    const inserted = this.#select(identity.request.idempotencyKey);
    if (!inserted) throw new Error("durable command receipt was not committed");
    return inserted;
  }

  complete(
    identity: VerifiedCommandIdentity,
    httpStatus: 200 | 409,
    result: unknown,
  ): StoredCommand {
    const resultJson = canonicalJson(result);
    const resultSha256 = sha256Hex(resultJson);
    if (Buffer.byteLength(resultJson, "utf8") > 65_536) {
      throw new Error("command result exceeds durable receipt limit");
    }
    this.#transaction(() => {
      const current = this.#select(identity.request.idempotencyKey);
      if (!current) throw new Error("command receipt is missing");
      this.#assertIdentity(current, identity);
      if (current.state === "COMPLETED") {
        if (current.httpStatus !== httpStatus || canonicalJson(current.result) !== resultJson) {
          throw new Error("durable result differs from the completed receipt");
        }
        return;
      }
      let sessionUlid: string | null = null;
      if (httpStatus === 200 && identity.request.commandTopic === "drawpile.document.provision") {
        sessionUlid = DrawpileDocumentProvisionAgentResponseSchema.parse(result)
          .drawpileSessionUlid;
      }
      const update = this.#database
        .prepare(
          `UPDATE commands
           SET state = 'COMPLETED', http_status = ?, result_json = ?,
               result_sha256 = ?,
               drawpile_session_ulid = COALESCE(?, drawpile_session_ulid), completed_at = ?
           WHERE idempotency_key = ? AND state = 'PENDING'`,
        )
        .run(
          httpStatus,
          resultJson,
          resultSha256,
          sessionUlid,
          new Date().toISOString(),
          identity.request.idempotencyKey,
        );
      if (update.changes !== 1) throw new Error("durable command completion was not committed");
    });
    const completed = this.#select(identity.request.idempotencyKey);
    if (!completed || completed.state !== "COMPLETED") {
      throw new Error("durable command completion is unavailable");
    }
    return completed;
  }

  findProvisionEvidence(
    drawingDocumentId: string,
    drawpileSessionUlid: string,
  ): ProvisionEvidence | undefined {
    const row = this.#database
      .prepare(
        `SELECT result_json, result_sha256, identity_json, identity_sha256, payload_sha256
         FROM commands
         WHERE command_topic = 'drawpile.document.provision'
           AND state = 'COMPLETED' AND http_status = 200
           AND drawing_document_id = ? AND drawpile_session_ulid = ?`,
      )
      .get(drawingDocumentId, drawpileSessionUlid) as {
        result_json?: unknown;
        result_sha256?: unknown;
        identity_json?: unknown;
        identity_sha256?: unknown;
        payload_sha256?: unknown;
      } | undefined;
    if (!row) return undefined;
    if (
      typeof row.result_json !== "string" ||
      typeof row.result_sha256 !== "string" ||
      typeof row.identity_json !== "string" ||
      typeof row.identity_sha256 !== "string" ||
      typeof row.payload_sha256 !== "string"
    ) throw new Error("durable provision evidence row is corrupt");
    let response;
    let request;
    try {
      response = DrawpileDocumentProvisionAgentResponseSchema.parse(
        JSON.parse(row.result_json),
      );
      request = NativeProvisionRequestSchema.parse(JSON.parse(row.identity_json));
    } catch {
      throw new Error("durable provision evidence cannot be parsed");
    }
    if (
      canonicalJson(request) !== row.identity_json ||
      sha256Hex(row.identity_json) !== row.identity_sha256 ||
      canonicalJson(response) !== row.result_json ||
      sha256Hex(row.result_json) !== row.result_sha256 ||
      request.payloadSha256 !== row.payload_sha256 ||
      response.commandTopic !== request.commandTopic ||
      response.idempotencyKey !== request.idempotencyKey ||
      response.payloadSha256 !== request.payloadSha256 ||
      response.drawingDocumentId !== drawingDocumentId ||
      request.drawingDocumentId !== drawingDocumentId ||
      response.drawpileSessionUlid !== drawpileSessionUlid ||
      response.sessionAlias !== request.bootstrapContract.sessionAlias ||
      response.backgroundBlobSha256 !== request.bootstrapContract.backgroundBlobSha256 ||
      response.backgroundPixelSha256 !== request.bootstrapContract.backgroundPixelSha256 ||
      response.adminDescriptionSha256 !== request.bootstrapContract.adminDescriptionSha256 ||
      response.bootstrapContractSha256 !== request.bootstrapContractSha256
    ) {
      throw new Error("durable provision evidence identity is corrupt");
    }
    return {
      sessionAlias: response.sessionAlias,
      photoLayerId: response.photoLayerId,
      backgroundPixelSha256: response.backgroundPixelSha256,
      adminDescriptionSha256: response.adminDescriptionSha256,
      bootstrapContractSha256: response.bootstrapContractSha256,
    };
  }

  close(): void {
    this.#database.close();
    if (this.#instanceLock.isTransaction) this.#instanceLock.exec("ROLLBACK");
    this.#instanceLock.close();
  }

  #select(idempotencyKey: string): StoredCommand | undefined {
    const raw = this.#database
      .prepare(
        `SELECT idempotency_key, command_topic, payload_sha256, identity_sha256,
                identity_json, state, http_status, result_json, result_sha256
         FROM commands WHERE idempotency_key = ?`,
      )
      .get(idempotencyKey);
    if (!raw) return undefined;
    const row = StoredRowSchema.parse(raw);
    const result = row.result_json === null ? undefined : JSON.parse(row.result_json);
    if (
      result !== undefined &&
      (canonicalJson(result) !== row.result_json ||
        sha256Hex(row.result_json) !== row.result_sha256)
    ) {
      throw new Error("durable command result integrity is corrupt");
    }
    return {
      idempotencyKey: row.idempotency_key,
      commandTopic: row.command_topic,
      payloadSha256: row.payload_sha256,
      identitySha256: row.identity_sha256,
      identityJson: row.identity_json,
      state: row.state,
      ...(row.http_status === null ? {} : { httpStatus: row.http_status }),
      ...(result === undefined ? {} : { result }),
    };
  }

  #assertIdentity(existing: StoredCommand, identity: VerifiedCommandIdentity): void {
    if (
      existing.commandTopic !== identity.request.commandTopic ||
      existing.payloadSha256 !== identity.request.payloadSha256 ||
      existing.identitySha256 !== identity.identitySha256 ||
      existing.identityJson !== identity.identityJson
    ) {
      throw new IdempotencyConflictError();
    }
  }

  #transaction(action: () => void): void {
    this.#database.exec("BEGIN IMMEDIATE");
    try {
      action();
      this.#database.exec("COMMIT");
    } catch (error) {
      this.#database.exec("ROLLBACK");
      throw error;
    }
  }
}
