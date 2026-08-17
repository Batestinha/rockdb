import { createHash, randomUUID } from "node:crypto";
import { constants } from "node:fs";
import {
  link,
  lstat,
  mkdir,
  open,
  readdir,
  realpath,
  unlink,
} from "node:fs/promises";
import { dirname, join } from "node:path";
import {
  canonicalJson,
  MediaCleanupGatewayReceiptSchema,
  MediaCleanupPurgeRequestSchema,
  RockdevProtectedPhotoMimeTypeSchema,
  UploadGatewayRejectionReceiptSchema,
  type MediaCleanupGatewayReceipt,
  type MediaCleanupPurgeRequest,
  type MediaCleanupTarget,
  type UploadGatewayRejectionReceipt,
} from "@topomare/contracts";
import { z } from "zod";

const UuidSchema = z.string().uuid();
const Sha256Schema = z.string().regex(/^[a-f0-9]{64}$/u);
const IsoDateTimeSchema = z.string().datetime({ offset: true });
const ObjectKeySchema = z.string().regex(/^sha256\/[a-f0-9]{2}\/[a-f0-9]{64}$/u);

export const UploadAuthorizationRecordSchema = z
  .object({
    schemaVersion: z.literal(1),
    uploadId: UuidSchema,
    stagedObjectKey: z.string().regex(/^staged\/rockdev\/[0-9a-f-]{36}$/u),
    expectedSha256: Sha256Schema,
    expectedByteSize: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
    expectedMimeType: RockdevProtectedPhotoMimeTypeSchema,
    expectedWidth: z.number().int().positive().max(2_147_483_647),
    expectedHeight: z.number().int().positive().max(2_147_483_647),
    expiresAt: IsoDateTimeSchema,
  })
  .strict()
  .superRefine((record, context) => {
    if (record.stagedObjectKey !== `staged/rockdev/${record.uploadId}`) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["stagedObjectKey"],
        message: "staged object key must be derived from the upload ID",
      });
    }
  });
export type UploadAuthorizationRecord = z.infer<typeof UploadAuthorizationRecordSchema>;

export const ObjectMetadataSchema = z
  .object({
    schemaVersion: z.literal(1),
    objectKey: ObjectKeySchema,
    sha256: Sha256Schema,
    byteSize: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
    mimeType: RockdevProtectedPhotoMimeTypeSchema,
    width: z.number().int().positive().max(2_147_483_647),
    height: z.number().int().positive().max(2_147_483_647),
    canonicalPixelSha256: Sha256Schema,
    pixelDecoderSha256: Sha256Schema,
    verifiedAt: IsoDateTimeSchema,
  })
  .strict()
  .superRefine((metadata, context) => {
    if (metadata.objectKey !== `sha256/${metadata.sha256.slice(0, 2)}/${metadata.sha256}`) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["objectKey"],
        message: "object key must match its byte digest",
      });
    }
  });
export type ObjectMetadata = z.infer<typeof ObjectMetadataSchema>;

export const FinalizedUploadRecordSchema = z
  .object({
    schemaVersion: z.literal(1),
    uploadId: UuidSchema,
    stagedObjectKey: z.string().regex(/^staged\/rockdev\/[0-9a-f-]{36}$/u),
    object: ObjectMetadataSchema,
  })
  .strict();
export type FinalizedUploadRecord = z.infer<typeof FinalizedUploadRecordSchema>;

export const RejectedUploadRecordSchema = UploadGatewayRejectionReceiptSchema;
export type RejectedUploadRecord = UploadGatewayRejectionReceipt;

export function rejectedUploadReceiptSha256(record: RejectedUploadRecord): string {
  return createHash("sha256").update(canonicalJson(record), "utf8").digest("hex");
}

const CleanupPreparationSchema = z
  .object({
    schemaVersion: z.literal(1),
    request: MediaCleanupPurgeRequestSchema,
    disposition: z.enum(["PRESENT", "ABSENT"]),
    objectMetadata: ObjectMetadataSchema.nullable(),
    preparedAt: IsoDateTimeSchema,
  })
  .strict()
  .superRefine((preparation, context) => {
    if (
      (preparation.request.target.kind === "PROTECTED_OBJECT" &&
        (preparation.disposition !== "PRESENT" || preparation.objectMetadata === null)) ||
      (preparation.request.target.kind === "STAGED_UPLOAD" &&
        preparation.objectMetadata !== null)
    ) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["objectMetadata"],
        message: "cleanup preparation evidence does not match target kind",
      });
    }
  });
type CleanupPreparation = z.infer<typeof CleanupPreparationSchema>;

export class MediaStoreError extends Error {
  constructor(readonly code: "not_found" | "conflict" | "corrupt") {
    super(code);
  }
}

export class MediaStore {
  readonly #authorizations: string;
  readonly #staged: string;
  readonly #objectsRoot: string;
  readonly #objects: string;
  readonly #objectMetadataRoot: string;
  readonly #objectMetadata: string;
  readonly #finalized: string;
  readonly #rejected: string;
  readonly #cleanupPreparations: string;
  readonly #cleanupReceipts: string;
  readonly #uploadOperations = new Map<string, Promise<void>>();
  readonly #cleanupOperations = new Map<string, Promise<void>>();

  constructor(
    readonly root: string,
    private readonly maximumObjectBytes: number,
  ) {
    this.#authorizations = join(root, "authorizations");
    this.#staged = join(root, "staged");
    this.#objectsRoot = join(root, "objects");
    this.#objects = join(this.#objectsRoot, "sha256");
    this.#objectMetadataRoot = join(root, "object-metadata");
    this.#objectMetadata = join(this.#objectMetadataRoot, "sha256");
    this.#finalized = join(root, "finalized-uploads");
    this.#rejected = join(root, "rejected-uploads");
    this.#cleanupPreparations = join(root, "cleanup-preparations");
    this.#cleanupReceipts = join(root, "cleanup-receipts");
  }

  async initialize(): Promise<void> {
    await this.assertCanonicalRoot();
    for (const path of [
      this.#authorizations,
      this.#staged,
      this.#objectsRoot,
      this.#objects,
      this.#objectMetadataRoot,
      this.#objectMetadata,
      this.#finalized,
      this.#rejected,
      this.#cleanupPreparations,
      this.#cleanupReceipts,
    ]) {
      await this.ensurePrivateDirectory(path);
    }
    await this.recoverOrphanTemporaryFiles();
  }

  async assertReady(): Promise<void> {
    await this.assertCanonicalRoot();
    for (const path of [
      this.#authorizations,
      this.#staged,
      this.#objectsRoot,
      this.#objects,
      this.#objectMetadataRoot,
      this.#objectMetadata,
      this.#finalized,
      this.#rejected,
      this.#cleanupPreparations,
      this.#cleanupReceipts,
    ]) {
      await this.assertPrivateDirectory(path);
    }
  }

  async saveAuthorization(recordInput: UploadAuthorizationRecord): Promise<void> {
    const record = UploadAuthorizationRecordSchema.parse(recordInput);
    const path = this.authorizationPath(record.uploadId);
    const bytes = this.jsonBytes(record);
    const created = await this.writeAtomicExclusive(path, bytes);
    if (!created) await this.assertExactFile(path, bytes, 65_536);
  }

  async readAuthorization(uploadId: string): Promise<UploadAuthorizationRecord> {
    return UploadAuthorizationRecordSchema.parse(
      await this.readJson(this.authorizationPath(UuidSchema.parse(uploadId)), 65_536),
    );
  }

  async readFinalized(uploadId: string): Promise<FinalizedUploadRecord | undefined> {
    const path = this.finalizedPath(UuidSchema.parse(uploadId));
    try {
      return FinalizedUploadRecordSchema.parse(await this.readJson(path, 65_536));
    } catch (error) {
      if (error instanceof MediaStoreError && error.code === "not_found") return undefined;
      throw error;
    }
  }

  async readRejected(uploadId: string): Promise<RejectedUploadRecord | undefined> {
    const path = this.rejectedPath(UuidSchema.parse(uploadId));
    try {
      return RejectedUploadRecordSchema.parse(await this.readJson(path, 65_536));
    } catch (error) {
      if (error instanceof MediaStoreError && error.code === "not_found") return undefined;
      throw error;
    }
  }

  async rejectUpload(recordInput: RejectedUploadRecord): Promise<RejectedUploadRecord> {
    const record = RejectedUploadRecordSchema.parse(recordInput);
    const bytes = this.jsonBytes(record);
    if (!(await this.writeAtomicExclusive(this.rejectedPath(record.uploadId), bytes))) {
      await this.assertExactFile(this.rejectedPath(record.uploadId), bytes, 65_536);
    }
    await this.removeAuthorization(record.uploadId);
    return record;
  }

  async withUploadLock<T>(uploadIdInput: string, operation: () => Promise<T>): Promise<T> {
    const uploadId = UuidSchema.parse(uploadIdInput);
    const previous = this.#uploadOperations.get(uploadId) ?? Promise.resolve();
    let release = (): void => undefined;
    const current = new Promise<void>((resolve) => {
      release = resolve;
    });
    this.#uploadOperations.set(uploadId, current);
    await previous;
    try {
      return await operation();
    } finally {
      release();
      if (this.#uploadOperations.get(uploadId) === current) {
        this.#uploadOperations.delete(uploadId);
      }
    }
  }

  async putStaged(uploadIdInput: string, bytes: Buffer): Promise<void> {
    const uploadId = UuidSchema.parse(uploadIdInput);
    if (bytes.length <= 0 || bytes.length > this.maximumObjectBytes) {
      throw new MediaStoreError("conflict");
    }
    const path = this.stagedPath(uploadId);
    const created = await this.writeAtomicExclusive(path, bytes);
    if (!created) await this.assertExactFile(path, bytes, this.maximumObjectBytes);
  }

  async readStaged(uploadIdInput: string): Promise<Buffer> {
    return this.readFile(this.stagedPath(UuidSchema.parse(uploadIdInput)), this.maximumObjectBytes);
  }

  async promote(
    authorizationInput: UploadAuthorizationRecord,
    objectInput: ObjectMetadata,
  ): Promise<FinalizedUploadRecord> {
    const authorization = UploadAuthorizationRecordSchema.parse(authorizationInput);
    const object = ObjectMetadataSchema.parse(objectInput);
    const stagedPath = this.stagedPath(authorization.uploadId);
    const objectPath = this.objectPath(object.sha256);
    const metadataPath = this.objectMetadataPath(object.sha256);
    await this.ensurePrivateDirectory(dirname(objectPath));
    await this.ensurePrivateDirectory(dirname(metadataPath));
    try {
      await link(stagedPath, objectPath);
      await this.syncDirectory(dirname(objectPath));
    } catch (error) {
      if (this.errorCode(error) !== "EEXIST") throw error;
      const existing = await this.readFile(objectPath, this.maximumObjectBytes);
      if (createHash("sha256").update(existing).digest("hex") !== object.sha256) {
        throw new MediaStoreError("corrupt");
      }
    }
    const objectBytes = this.jsonBytes(object);
    let stableObject = object;
    if (!(await this.writeAtomicExclusive(metadataPath, objectBytes))) {
      const existing = ObjectMetadataSchema.parse(await this.readJson(metadataPath, 65_536));
      this.assertSameObjectEvidence(existing, object);
      stableObject = existing;
    }
    const verifiedObject = await this.readVerifiedObject(object.sha256);
    if (!this.objectMetadataEqual(verifiedObject.metadata, stableObject)) {
      throw new MediaStoreError("corrupt");
    }
    const finalized = FinalizedUploadRecordSchema.parse({
      schemaVersion: 1,
      uploadId: authorization.uploadId,
      stagedObjectKey: authorization.stagedObjectKey,
      object: stableObject,
    });
    const finalizedBytes = this.jsonBytes(finalized);
    if (!(await this.writeAtomicExclusive(this.finalizedPath(authorization.uploadId), finalizedBytes))) {
      await this.assertExactFile(
        this.finalizedPath(authorization.uploadId),
        finalizedBytes,
        65_536,
      );
    }
    await this.cleanupTerminalUpload(authorization.uploadId);
    return finalized;
  }

  async readVerifiedFinalized(uploadIdInput: string): Promise<FinalizedUploadRecord | undefined> {
    const uploadId = UuidSchema.parse(uploadIdInput);
    const finalized = await this.readFinalized(uploadId);
    if (!finalized) return undefined;
    let verified: Awaited<ReturnType<MediaStore["readVerifiedObject"]>>;
    try {
      verified = await this.readVerifiedObject(finalized.object.sha256);
    } catch (error) {
      if (error instanceof MediaStoreError && error.code === "not_found") {
        throw new MediaStoreError("corrupt");
      }
      throw error;
    }
    if (!this.objectMetadataEqual(verified.metadata, finalized.object)) {
      throw new MediaStoreError("corrupt");
    }
    await this.cleanupTerminalUpload(uploadId);
    return finalized;
  }

  async readVerifiedObject(sha256Input: string): Promise<{
    metadata: ObjectMetadata;
    bytes: Buffer;
  }> {
    const sha256 = Sha256Schema.parse(sha256Input);
    const metadata = ObjectMetadataSchema.parse(
      await this.readJson(this.objectMetadataPath(sha256), 65_536),
    );
    const bytes = await this.readFile(this.objectPath(sha256), this.maximumObjectBytes);
    if (
      metadata.sha256 !== sha256 ||
      metadata.byteSize !== bytes.length ||
      createHash("sha256").update(bytes).digest("hex") !== sha256
    ) {
      throw new MediaStoreError("corrupt");
    }
    return { metadata, bytes };
  }

  async purgeCleanupTarget(
    requestInput: MediaCleanupPurgeRequest,
    now: () => Date = () => new Date(),
  ): Promise<MediaCleanupGatewayReceipt> {
    const request = MediaCleanupPurgeRequestSchema.parse(requestInput);
    const lockKey = request.target.kind === "STAGED_UPLOAD"
      ? `staged:${request.target.uploadId}`
      : `object:${request.target.sha256}`;
    return this.withCleanupLock(lockKey, async () => {
      const replay = await this.readCleanupReceipt(request.cleanupRequestId);
      if (replay) {
        this.assertReceiptMatchesRequest(replay, request);
        return replay;
      }

      let preparation = await this.readCleanupPreparation(request.cleanupRequestId);
      if (preparation) {
        this.assertCleanupAuthorizationMatches(preparation.request, request);
      } else {
        preparation = await this.prepareCleanup(request, now);
      }
      await this.resumePreparedCleanup(preparation);
      const completedAt = IsoDateTimeSchema.parse(now().toISOString());
      const receipt = MediaCleanupGatewayReceiptSchema.parse({
        schemaVersion: 1,
        cleanupRequestId: request.cleanupRequestId,
        leaseToken: preparation.request.leaseToken,
        workerInstanceId: preparation.request.workerInstanceId,
        targetBindingSha256: request.targetBindingSha256,
        targetKind: request.target.kind,
        storageKey: request.target.storageKey,
        sha256: request.target.sha256,
        byteSize: request.target.byteSize,
        outcome: preparation.disposition === "PRESENT" ? "DELETED" : "ABSENT",
        preparedAt: preparation.preparedAt,
        completedAt,
      });
      const receiptBytes = this.jsonBytes(receipt);
      const receiptPath = this.cleanupReceiptPath(request.cleanupRequestId);
      if (!(await this.writeAtomicExclusive(receiptPath, receiptBytes))) {
        await this.assertExactFile(receiptPath, receiptBytes, 65_536);
      }
      return receipt;
    });
  }

  private async withCleanupLock<T>(key: string, operation: () => Promise<T>): Promise<T> {
    const previous = this.#cleanupOperations.get(key) ?? Promise.resolve();
    let release = (): void => undefined;
    const current = new Promise<void>((resolve) => {
      release = resolve;
    });
    this.#cleanupOperations.set(key, current);
    await previous;
    try {
      return await operation();
    } finally {
      release();
      if (this.#cleanupOperations.get(key) === current) this.#cleanupOperations.delete(key);
    }
  }

  private async prepareCleanup(
    request: MediaCleanupPurgeRequest,
    now: () => Date,
  ): Promise<CleanupPreparation> {
    let disposition: "PRESENT" | "ABSENT";
    let objectMetadata: ObjectMetadata | null = null;
    let uploadAuthorization: UploadAuthorizationRecord | undefined;
    if (request.target.kind === "PROTECTED_OBJECT") {
      const verified = await this.readVerifiedObject(request.target.sha256);
      this.assertObjectTargetMatchesMetadata(request.target, verified.metadata);
      disposition = "PRESENT";
      objectMetadata = verified.metadata;
    } else {
      if (await this.readFinalized(request.target.uploadId)) {
        throw new MediaStoreError("conflict");
      }
      if (request.target.terminalState === "CANCELLED") {
        const rejected = await this.readRejected(request.target.uploadId);
        if (
          !rejected ||
          request.target.gatewayRejectionReceipt === null ||
          request.target.gatewayRejectionReceiptSha256 === null ||
          canonicalJson(rejected) !== canonicalJson(request.target.gatewayRejectionReceipt) ||
          rejectedUploadReceiptSha256(rejected) !==
            request.target.gatewayRejectionReceiptSha256
        ) {
          throw new MediaStoreError("corrupt");
        }
      } else {
        uploadAuthorization = await this.readAuthorization(request.target.uploadId);
        this.assertStagedTargetMatchesAuthorization(request.target, uploadAuthorization);
      }
      const staged = await this.readOptionalStaged(request.target.uploadId);
      if (staged) {
        if (
          staged.length !== request.target.byteSize ||
          createHash("sha256").update(staged).digest("hex") !== request.target.sha256
        ) {
          throw new MediaStoreError("corrupt");
        }
        disposition = "PRESENT";
      } else if (request.target.terminalState === "EXPIRED") {
        disposition = "ABSENT";
      } else {
        throw new MediaStoreError("corrupt");
      }
    }
    const preparedAt = IsoDateTimeSchema.parse(now().toISOString());
    if (new Date(request.leaseExpiresAt).getTime() < new Date(preparedAt).getTime()) {
      throw new MediaStoreError("conflict");
    }
    if (
      uploadAuthorization &&
      new Date(uploadAuthorization.expiresAt).getTime() > new Date(preparedAt).getTime()
    ) {
      throw new MediaStoreError("conflict");
    }
    const preparation = CleanupPreparationSchema.parse({
      schemaVersion: 1,
      request,
      disposition,
      objectMetadata,
      preparedAt,
    });
    const bytes = this.jsonBytes(preparation);
    const path = this.cleanupPreparationPath(request.cleanupRequestId);
    if (!(await this.writeAtomicExclusive(path, bytes))) {
      await this.assertExactFile(path, bytes, 65_536);
    }
    return preparation;
  }

  private async resumePreparedCleanup(preparation: CleanupPreparation): Promise<void> {
    const request = preparation.request;
    if (request.target.kind === "PROTECTED_OBJECT") {
      const objectBytes = await this.readOptionalFile(
        this.objectPath(request.target.sha256),
        this.maximumObjectBytes,
      );
      if (objectBytes) {
        if (
          objectBytes.length !== request.target.byteSize ||
          createHash("sha256").update(objectBytes).digest("hex") !== request.target.sha256
        ) {
          throw new MediaStoreError("corrupt");
        }
        await this.removeFileAndSync(this.objectPath(request.target.sha256));
      }
      const metadata = await this.readOptionalObjectMetadata(request.target.sha256);
      if (metadata) {
        if (
          preparation.objectMetadata === null ||
          !this.objectMetadataEqual(metadata, preparation.objectMetadata)
        ) {
          throw new MediaStoreError("corrupt");
        }
        await this.removeFileAndSync(this.objectMetadataPath(request.target.sha256));
      }
      return;
    }

    const staged = await this.readOptionalStaged(request.target.uploadId);
    if (staged) {
      if (
        preparation.disposition !== "PRESENT" ||
        staged.length !== request.target.byteSize ||
        createHash("sha256").update(staged).digest("hex") !== request.target.sha256
      ) {
        throw new MediaStoreError("corrupt");
      }
      await this.removeFileAndSync(this.stagedPath(request.target.uploadId));
    }
    const authorization = await this.readOptionalAuthorization(request.target.uploadId);
    if (authorization) {
      if (request.target.terminalState !== "EXPIRED") throw new MediaStoreError("corrupt");
      this.assertStagedTargetMatchesAuthorization(request.target, authorization);
      await this.removeFileAndSync(this.authorizationPath(request.target.uploadId));
    }
  }

  private assertObjectTargetMatchesMetadata(
    target: Extract<MediaCleanupTarget, { kind: "PROTECTED_OBJECT" }>,
    metadata: ObjectMetadata,
  ): void {
    if (
      metadata.objectKey !== target.storageKey ||
      metadata.sha256 !== target.sha256 ||
      metadata.byteSize !== target.byteSize ||
      metadata.mimeType !== target.mimeType ||
      metadata.width !== target.width ||
      metadata.height !== target.height ||
      metadata.verifiedAt !== target.verifiedAt
    ) {
      throw new MediaStoreError("conflict");
    }
  }

  private assertStagedTargetMatchesAuthorization(
    target: Extract<MediaCleanupTarget, { kind: "STAGED_UPLOAD" }>,
    authorization: UploadAuthorizationRecord,
  ): void {
    if (
      authorization.uploadId !== target.uploadId ||
      authorization.stagedObjectKey !== target.storageKey ||
      authorization.expectedSha256 !== target.sha256 ||
      authorization.expectedByteSize !== target.byteSize ||
      authorization.expectedMimeType !== target.mimeType ||
      authorization.expectedWidth !== target.width ||
      authorization.expectedHeight !== target.height ||
      authorization.expiresAt !== target.expiresAt
    ) {
      throw new MediaStoreError("conflict");
    }
  }

  private assertReceiptMatchesRequest(
    receipt: MediaCleanupGatewayReceipt,
    request: MediaCleanupPurgeRequest,
  ): void {
    if (
      receipt.cleanupRequestId !== request.cleanupRequestId ||
      receipt.targetBindingSha256 !== request.targetBindingSha256 ||
      receipt.targetKind !== request.target.kind ||
      receipt.storageKey !== request.target.storageKey ||
      receipt.sha256 !== request.target.sha256 ||
      receipt.byteSize !== request.target.byteSize
    ) {
      throw new MediaStoreError("conflict");
    }
  }

  private assertCleanupAuthorizationMatches(
    retained: MediaCleanupPurgeRequest,
    candidate: MediaCleanupPurgeRequest,
  ): void {
    if (
      retained.cleanupRequestId !== candidate.cleanupRequestId ||
      retained.targetBindingSha256 !== candidate.targetBindingSha256 ||
      canonicalJson(retained.target) !== canonicalJson(candidate.target)
    ) {
      throw new MediaStoreError("conflict");
    }
  }

  private async readCleanupPreparation(requestId: string): Promise<CleanupPreparation | undefined> {
    try {
      return CleanupPreparationSchema.parse(
        await this.readJson(this.cleanupPreparationPath(UuidSchema.parse(requestId)), 65_536),
      );
    } catch (error) {
      if (error instanceof MediaStoreError && error.code === "not_found") return undefined;
      throw error;
    }
  }

  private async readCleanupReceipt(
    requestId: string,
  ): Promise<MediaCleanupGatewayReceipt | undefined> {
    try {
      return MediaCleanupGatewayReceiptSchema.parse(
        await this.readJson(this.cleanupReceiptPath(UuidSchema.parse(requestId)), 65_536),
      );
    } catch (error) {
      if (error instanceof MediaStoreError && error.code === "not_found") return undefined;
      throw error;
    }
  }

  private authorizationPath(uploadId: string): string {
    return join(this.#authorizations, `${uploadId}.json`);
  }

  private stagedPath(uploadId: string): string {
    return join(this.#staged, uploadId);
  }

  private finalizedPath(uploadId: string): string {
    return join(this.#finalized, `${uploadId}.json`);
  }

  private rejectedPath(uploadId: string): string {
    return join(this.#rejected, `${uploadId}.json`);
  }

  private cleanupPreparationPath(requestId: string): string {
    return join(this.#cleanupPreparations, `${requestId}.json`);
  }

  private cleanupReceiptPath(requestId: string): string {
    return join(this.#cleanupReceipts, `${requestId}.json`);
  }

  private objectPath(sha256: string): string {
    return join(this.#objects, sha256.slice(0, 2), sha256);
  }

  private objectMetadataPath(sha256: string): string {
    return join(this.#objectMetadata, sha256.slice(0, 2), `${sha256}.json`);
  }

  private jsonBytes(value: unknown): Buffer {
    return Buffer.from(`${canonicalJson(value)}\n`, "utf8");
  }

  private objectMetadataEqual(left: ObjectMetadata, right: ObjectMetadata): boolean {
    return canonicalJson(left) === canonicalJson(right);
  }

  private assertSameObjectEvidence(existing: ObjectMetadata, candidate: ObjectMetadata): void {
    if (
      existing.objectKey !== candidate.objectKey ||
      existing.sha256 !== candidate.sha256 ||
      existing.byteSize !== candidate.byteSize ||
      existing.mimeType !== candidate.mimeType ||
      existing.width !== candidate.width ||
      existing.height !== candidate.height ||
      existing.canonicalPixelSha256 !== candidate.canonicalPixelSha256
    ) {
      throw new MediaStoreError("conflict");
    }
  }

  private async cleanupTerminalUpload(uploadId: string): Promise<void> {
    let stagedRemoved = false;
    try {
      await unlink(this.stagedPath(uploadId));
      stagedRemoved = true;
    } catch (error) {
      if (this.errorCode(error) !== "ENOENT") throw error;
    }
    await this.removeAuthorization(uploadId);
    if (stagedRemoved) await this.syncDirectory(this.#staged);
  }

  private async removeAuthorization(uploadId: string): Promise<void> {
    let removed = false;
    try {
      await unlink(this.authorizationPath(uploadId));
      removed = true;
    } catch (error) {
      if (this.errorCode(error) !== "ENOENT") throw error;
    }
    if (removed) await this.syncDirectory(this.#authorizations);
  }

  private async readJson(path: string, maximumBytes: number): Promise<unknown> {
    const bytes = await this.readFile(path, maximumBytes);
    try {
      return JSON.parse(bytes.toString("utf8")) as unknown;
    } catch {
      throw new MediaStoreError("corrupt");
    }
  }

  private async readFile(path: string, maximumBytes: number): Promise<Buffer> {
    let handle;
    try {
      handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
      const stat = await handle.stat();
      const currentUid = process.getuid?.();
      if (
        !stat.isFile() ||
        stat.size <= 0 ||
        stat.size > maximumBytes ||
        (stat.mode & 0o077) !== 0 ||
        (currentUid !== undefined && stat.uid !== currentUid)
      ) {
        throw new MediaStoreError("corrupt");
      }
      return await handle.readFile();
    } catch (error) {
      if (this.errorCode(error) === "ENOENT") throw new MediaStoreError("not_found");
      throw error;
    } finally {
      await handle?.close().catch(() => undefined);
    }
  }

  private async readOptionalFile(path: string, maximumBytes: number): Promise<Buffer | undefined> {
    try {
      return await this.readFile(path, maximumBytes);
    } catch (error) {
      if (error instanceof MediaStoreError && error.code === "not_found") return undefined;
      throw error;
    }
  }

  private async readOptionalStaged(uploadId: string): Promise<Buffer | undefined> {
    return this.readOptionalFile(this.stagedPath(UuidSchema.parse(uploadId)), this.maximumObjectBytes);
  }

  private async readOptionalAuthorization(
    uploadId: string,
  ): Promise<UploadAuthorizationRecord | undefined> {
    try {
      return await this.readAuthorization(uploadId);
    } catch (error) {
      if (error instanceof MediaStoreError && error.code === "not_found") return undefined;
      throw error;
    }
  }

  private async readOptionalObjectMetadata(sha256: string): Promise<ObjectMetadata | undefined> {
    try {
      return ObjectMetadataSchema.parse(
        await this.readJson(this.objectMetadataPath(Sha256Schema.parse(sha256)), 65_536),
      );
    } catch (error) {
      if (error instanceof MediaStoreError && error.code === "not_found") return undefined;
      throw error;
    }
  }

  private async removeFileAndSync(path: string): Promise<void> {
    try {
      await unlink(path);
    } catch (error) {
      if (this.errorCode(error) === "ENOENT") return;
      throw error;
    }
    await this.syncDirectory(dirname(path));
  }

  private async assertExactFile(path: string, expected: Buffer, maximumBytes: number): Promise<void> {
    const actual = await this.readFile(path, maximumBytes);
    if (!actual.equals(expected)) throw new MediaStoreError("conflict");
  }

  private async writeAtomicExclusive(path: string, bytes: Buffer): Promise<boolean> {
    const temporaryPath = join(dirname(path), `.tmp-${randomUUID()}`);
    let handle;
    try {
      handle = await open(
        temporaryPath,
        constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW,
        0o600,
      );
      await handle.writeFile(bytes);
      await handle.sync();
      await handle.close();
      handle = undefined;
      try {
        await link(temporaryPath, path);
        await this.syncDirectory(dirname(path));
        return true;
      } catch (error) {
        if (this.errorCode(error) === "EEXIST") return false;
        throw error;
      }
    } finally {
      await handle?.close().catch(() => undefined);
      let removed = false;
      try {
        await unlink(temporaryPath);
        removed = true;
      } catch (error) {
        if (this.errorCode(error) !== "ENOENT") throw error;
      }
      if (removed) await this.syncDirectory(dirname(path));
    }
  }

  private errorCode(error: unknown): string | undefined {
    return typeof error === "object" && error !== null && "code" in error
      ? String((error as { code?: unknown }).code)
      : undefined;
  }

  private async assertPrivateDirectory(path: string): Promise<void> {
    const stat = await lstat(path);
    const currentUid = process.getuid?.();
    if (
      !stat.isDirectory() ||
      stat.isSymbolicLink() ||
      (stat.mode & 0o077) !== 0 ||
      (currentUid !== undefined && stat.uid !== currentUid)
    ) {
      throw new Error("media gateway storage directory is not private");
    }
  }

  private async assertCanonicalRoot(): Promise<void> {
    const rootStat = await lstat(this.root).catch(() => undefined);
    if (
      !rootStat?.isDirectory() ||
      rootStat.isSymbolicLink() ||
      await realpath(this.root) !== this.root
    ) {
      throw new Error("media gateway data root must be an existing real directory");
    }
    await this.assertPrivateDirectory(this.root);
  }

  private async ensurePrivateDirectory(path: string): Promise<void> {
    try {
      await mkdir(path, { mode: 0o700 });
    } catch (error) {
      if (this.errorCode(error) !== "EEXIST") throw error;
    }
    await this.assertPrivateDirectory(path);
    await this.syncDirectory(dirname(path));
  }

  private async recoverOrphanTemporaryFiles(): Promise<void> {
    for (const path of [
      this.#authorizations,
      this.#staged,
      this.#finalized,
      this.#rejected,
      this.#cleanupPreparations,
      this.#cleanupReceipts,
    ]) {
      await this.recoverTemporaryFilesInDirectory(path);
    }
    for (const base of [this.#objects, this.#objectMetadata]) {
      await this.recoverTemporaryFilesInDirectory(base);
      const entries = await readdir(base, { withFileTypes: true });
      for (const entry of entries) {
        if (!/^[a-f0-9]{2}$/u.test(entry.name)) continue;
        const path = join(base, entry.name);
        if (!entry.isDirectory() || entry.isSymbolicLink()) {
          throw new MediaStoreError("corrupt");
        }
        await this.assertPrivateDirectory(path);
        await this.recoverTemporaryFilesInDirectory(path);
      }
    }
  }

  private async recoverTemporaryFilesInDirectory(path: string): Promise<void> {
    let changed = false;
    for (const entry of await readdir(path, { withFileTypes: true })) {
      if (!/^\.tmp-[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u.test(entry.name)) {
        continue;
      }
      const temporaryPath = join(path, entry.name);
      const stat = await lstat(temporaryPath);
      const currentUid = process.getuid?.();
      if (
        !entry.isFile() ||
        entry.isSymbolicLink() ||
        !stat.isFile() ||
        (stat.mode & 0o777) !== 0o600 ||
        (currentUid !== undefined && stat.uid !== currentUid)
      ) {
        throw new MediaStoreError("corrupt");
      }
      await unlink(temporaryPath);
      changed = true;
    }
    if (changed) await this.syncDirectory(path);
  }

  private async syncDirectory(path: string): Promise<void> {
    let handle;
    try {
      handle = await open(
        path,
        constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW,
      );
      await handle.sync();
    } finally {
      await handle?.close().catch(() => undefined);
    }
  }
}
