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
import { canonicalJson, RockdevProtectedPhotoMimeTypeSchema } from "@topomare/contracts";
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

export const RejectedUploadRecordSchema = z
  .object({
    schemaVersion: z.literal(1),
    uploadId: UuidSchema,
    stagedObjectKey: z.string().regex(/^staged\/rockdev\/[0-9a-f-]{36}$/u),
    expectedSha256: Sha256Schema,
    pixelDecoderSha256: Sha256Schema,
    reason: z.enum(["image_decode_rejected", "image_evidence_rejected"]),
    rejectedAt: IsoDateTimeSchema,
  })
  .strict();
export type RejectedUploadRecord = z.infer<typeof RejectedUploadRecordSchema>;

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
  readonly #uploadOperations = new Map<string, Promise<void>>();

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
