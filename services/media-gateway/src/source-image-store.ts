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
  SourceImageObjectEvidenceV1Schema,
  SourceImageReceiptV1Schema,
  SourceImageWriteRequestV1Schema,
  type SourceImageObjectEvidenceV1,
  type SourceImageReceiptV1,
  type SourceImageWriteRequestV1,
  type SourceImageWriterAuthority,
} from "@topomare/contracts";
import { z } from "zod";
import { MediaStoreError } from "./store.js";

const UuidSchema = z.string().regex(
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u,
);
const Sha256Schema = z.string().regex(/^[a-f0-9]{64}$/u);
const MAX_LEDGER_RECORD_BYTES = 65_536;
const TEMPORARY_FILE_PATTERN =
  /^\.tmp-[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;
const REQUEST_FILE_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.json$/u;
const OBJECT_FILE_PATTERN = /^[a-f0-9]{64}$/u;
const OBJECT_METADATA_FILE_PATTERN = /^[a-f0-9]{64}\.json$/u;

const AUTHORITY_DIRECTORIES: Readonly<Record<SourceImageWriterAuthority, string>> = {
  MERGIN_IMPORT: "mergin-import",
  DRAWPILE_EXPORT_WRITE: "drawpile-export-write",
};

export interface DecodedSourceImageEvidence {
  mimeType: "image/jpeg" | "image/png" | "image/webp";
  width: number;
  height: number;
  canonicalPixelSha256: string;
  pixelDecoderSha256: string;
}

export type SourceImageObjectState =
  | { state: "ABSENT" }
  | { state: "BYTES_ONLY"; bytes: Buffer }
  | { state: "VERIFIED"; object: SourceImageObjectEvidenceV1; bytes: Buffer };

function sha256(value: string | Buffer): string {
  return createHash("sha256").update(value).digest("hex");
}

export function sourceImageRequestSha256(request: SourceImageWriteRequestV1): string {
  return sha256(canonicalJson(SourceImageWriteRequestV1Schema.parse(request)));
}

export function sourceImageBindingSha256(request: SourceImageWriteRequestV1): string {
  return sha256(canonicalJson(SourceImageWriteRequestV1Schema.parse(request).sourceBinding));
}

export function sourceImageReceiptSha256(receipt: SourceImageReceiptV1): string {
  const parsed = SourceImageReceiptV1Schema.parse(receipt);
  const { receiptSha256: _receiptSha256, ...body } = parsed;
  return sha256(canonicalJson(body));
}

export class SourceImageStore {
  readonly #root: string;
  readonly #requests: string;
  readonly #receipts: string;
  readonly #objectsRoot: string;
  readonly #objects: string;
  readonly #objectMetadataRoot: string;
  readonly #objectMetadata: string;
  readonly #operations = new Map<string, Promise<void>>();

  constructor(
    private readonly dataRoot: string,
    private readonly maximumObjectBytes: number,
  ) {
    this.#root = join(dataRoot, "source-images");
    this.#requests = join(this.#root, "requests");
    this.#receipts = join(this.#root, "receipts");
    this.#objectsRoot = join(this.#root, "objects");
    this.#objects = join(this.#objectsRoot, "sha256");
    this.#objectMetadataRoot = join(this.#root, "object-metadata");
    this.#objectMetadata = join(this.#objectMetadataRoot, "sha256");
  }

  async initialize(): Promise<void> {
    await this.assertCanonicalDataRoot();
    for (const path of [
      this.#root,
      this.#requests,
      this.#receipts,
      this.#objectsRoot,
      this.#objects,
      this.#objectMetadataRoot,
      this.#objectMetadata,
    ]) {
      await this.ensurePrivateDirectory(path);
    }
    for (const authority of Object.keys(AUTHORITY_DIRECTORIES) as SourceImageWriterAuthority[]) {
      await this.ensurePrivateDirectory(this.authorityDirectory(this.#requests, authority));
      await this.ensurePrivateDirectory(this.authorityDirectory(this.#receipts, authority));
    }
    await this.recoverAndValidateOwnedTree();
  }

  async assertReady(): Promise<void> {
    await this.assertCanonicalDataRoot();
    for (const path of [
      this.#root,
      this.#requests,
      this.#receipts,
      this.#objectsRoot,
      this.#objects,
      this.#objectMetadataRoot,
      this.#objectMetadata,
    ]) {
      await this.assertPrivateDirectory(path);
    }
    for (const authority of Object.keys(AUTHORITY_DIRECTORIES) as SourceImageWriterAuthority[]) {
      await this.assertPrivateDirectory(this.authorityDirectory(this.#requests, authority));
      await this.assertPrivateDirectory(this.authorityDirectory(this.#receipts, authority));
    }
  }

  async withRequestLock<T>(
    authority: SourceImageWriterAuthority,
    requestIdInput: string,
    operation: () => Promise<T>,
  ): Promise<T> {
    const requestId = UuidSchema.parse(requestIdInput);
    const key = `${authority}:${requestId}`;
    const previous = this.#operations.get(key) ?? Promise.resolve();
    let release = (): void => undefined;
    const current = new Promise<void>((resolve) => {
      release = resolve;
    });
    this.#operations.set(key, current);
    await previous;
    try {
      return await operation();
    } finally {
      release();
      if (this.#operations.get(key) === current) this.#operations.delete(key);
    }
  }

  async readRequest(
    authority: SourceImageWriterAuthority,
    requestIdInput: string,
  ): Promise<SourceImageWriteRequestV1 | undefined> {
    const requestId = UuidSchema.parse(requestIdInput);
    try {
      const request = SourceImageWriteRequestV1Schema.parse(
        await this.readJson(this.requestPath(authority, requestId), MAX_LEDGER_RECORD_BYTES),
      );
      if (request.authority !== authority || request.requestId !== requestId) {
        throw new MediaStoreError("corrupt");
      }
      return request;
    } catch (error) {
      if (error instanceof MediaStoreError && error.code === "not_found") return undefined;
      if (error instanceof MediaStoreError) throw error;
      throw new MediaStoreError("corrupt");
    }
  }

  async readReceipt(
    authority: SourceImageWriterAuthority,
    requestIdInput: string,
  ): Promise<SourceImageReceiptV1 | undefined> {
    const requestId = UuidSchema.parse(requestIdInput);
    try {
      const receipt = SourceImageReceiptV1Schema.parse(
        await this.readJson(this.receiptPath(authority, requestId), MAX_LEDGER_RECORD_BYTES),
      );
      if (
        receipt.authority !== authority ||
        receipt.requestId !== requestId ||
        sourceImageReceiptSha256(receipt) !== receipt.receiptSha256
      ) {
        throw new MediaStoreError("corrupt");
      }
      return receipt;
    } catch (error) {
      if (error instanceof MediaStoreError && error.code === "not_found") return undefined;
      if (error instanceof MediaStoreError) throw error;
      throw new MediaStoreError("corrupt");
    }
  }

  async put(
    requestInput: SourceImageWriteRequestV1,
    bytes: Buffer,
    evidenceInput: DecodedSourceImageEvidence,
    now: () => Date = () => new Date(),
  ): Promise<SourceImageReceiptV1> {
    const request = SourceImageWriteRequestV1Schema.parse(requestInput);
    return this.withRequestLock(request.authority, request.requestId, async () => {
      if (
        bytes.length <= 0 ||
        bytes.length > this.maximumObjectBytes ||
        bytes.length !== request.expectedByteSize ||
        sha256(bytes) !== request.expectedSha256
      ) {
        throw new MediaStoreError("conflict");
      }
      if (
        request.sourceBinding.kind === "MERGIN_ATTACHMENT" &&
        (createHash("sha1").update(bytes).digest("hex") !==
          request.sourceBinding.manifestFileSha1 ||
          bytes.length !== request.sourceBinding.manifestFileByteSize)
      ) {
        throw new MediaStoreError("conflict");
      }
      const evidence = this.parseDecodedEvidence(evidenceInput);
      if (
        request.sourceBinding.kind === "DRAWPILE_EXPORT" &&
        evidence.mimeType !== "image/png"
      ) {
        throw new MediaStoreError("conflict");
      }

      const requestBytes = this.jsonBytes(request);
      const requestPath = this.requestPath(request.authority, request.requestId);
      if (!(await this.writeAtomicExclusive(requestPath, requestBytes))) {
        await this.assertExactFile(requestPath, requestBytes, MAX_LEDGER_RECORD_BYTES);
      }

      const replay = await this.readReceipt(request.authority, request.requestId);
      if (replay) {
        this.assertReceiptMatchesRequest(replay, request);
        const object = await this.readVerifiedObject(replay.object.sha256);
        if (!object.bytes.equals(bytes) || !this.sameObjectEvidence(object.object, replay.object)) {
          throw new MediaStoreError("corrupt");
        }
        return replay;
      }

      const stableObject = await this.putObject(request, bytes, evidence, now);
      return this.persistReceipt(request, stableObject);
    });
  }

  async reconcileMerginRequest(
    requestInput: SourceImageWriteRequestV1,
    decode: (bytes: Buffer) => Promise<DecodedSourceImageEvidence>,
    now: () => Date = () => new Date(),
  ): Promise<SourceImageReceiptV1 | undefined> {
    const request = SourceImageWriteRequestV1Schema.parse(requestInput);
    if (request.authority !== "MERGIN_IMPORT" || request.sourceBinding.kind !== "MERGIN_ATTACHMENT") {
      throw new MediaStoreError("conflict");
    }
    const sourceBinding = request.sourceBinding;
    return this.withRequestLock(request.authority, request.requestId, async () => {
      const retained = await this.readRequest(request.authority, request.requestId);
      if (!retained) return undefined;
      if (canonicalJson(retained) !== canonicalJson(request)) {
        throw new MediaStoreError("conflict");
      }
      const replay = await this.readReceipt(request.authority, request.requestId);
      if (replay) {
        this.assertReceiptMatchesRequest(replay, request);
        return replay;
      }

      const state = await this.inspectObject(request.expectedSha256);
      if (state.state === "ABSENT") return undefined;
      const bytes = state.bytes;
      if (
        bytes.length !== request.expectedByteSize ||
        sha256(bytes) !== request.expectedSha256 ||
        createHash("sha1").update(bytes).digest("hex") !==
          sourceBinding.manifestFileSha1
      ) {
        throw new MediaStoreError("corrupt");
      }
      const stableObject = state.state === "VERIFIED"
        ? state.object
        : await this.putObject(request, bytes, this.parseDecodedEvidence(await decode(bytes)), now);
      return this.persistReceipt(request, stableObject);
    });
  }

  async inspectObject(sha256Input: string): Promise<SourceImageObjectState> {
    const digest = Sha256Schema.parse(sha256Input);
    // Object bytes are durably published before metadata. Preserve that order
    // while observing the two files so a concurrent first publication cannot
    // be misread as metadata-without-bytes corruption.
    const metadataBytes = await this.readOptionalFile(
      this.objectMetadataPath(digest),
      MAX_LEDGER_RECORD_BYTES,
    );
    const objectBytes = await this.readOptionalFile(
      this.objectPath(digest),
      this.maximumObjectBytes,
    );
    if (!metadataBytes && !objectBytes) return { state: "ABSENT" };
    if (!metadataBytes && objectBytes) {
      if (sha256(objectBytes) !== digest) throw new MediaStoreError("corrupt");
      return { state: "BYTES_ONLY", bytes: objectBytes };
    }
    if (metadataBytes && !objectBytes) throw new MediaStoreError("corrupt");
    let object: SourceImageObjectEvidenceV1;
    try {
      object = SourceImageObjectEvidenceV1Schema.parse(
        JSON.parse(metadataBytes!.toString("utf8")) as unknown,
      );
    } catch {
      throw new MediaStoreError("corrupt");
    }
    if (!metadataBytes!.equals(this.jsonBytes(object))) throw new MediaStoreError("corrupt");
    if (
      object.sha256 !== digest ||
      object.byteSize !== objectBytes!.length ||
      sha256(objectBytes!) !== digest
    ) {
      throw new MediaStoreError("corrupt");
    }
    return { state: "VERIFIED", object, bytes: objectBytes! };
  }

  async readVerifiedObject(sha256Input: string): Promise<{
    object: SourceImageObjectEvidenceV1;
    bytes: Buffer;
  }> {
    const state = await this.inspectObject(sha256Input);
    if (state.state === "ABSENT") throw new MediaStoreError("not_found");
    if (state.state === "BYTES_ONLY") throw new MediaStoreError("corrupt");
    return { object: state.object, bytes: state.bytes };
  }

  assertReceiptMatchesRequest(
    receiptInput: SourceImageReceiptV1,
    requestInput: SourceImageWriteRequestV1,
  ): void {
    const receipt = SourceImageReceiptV1Schema.parse(receiptInput);
    const request = SourceImageWriteRequestV1Schema.parse(requestInput);
    if (
      receipt.authority !== request.authority ||
      receipt.requestId !== request.requestId ||
      receipt.requestSha256 !== sourceImageRequestSha256(request) ||
      receipt.sourceBindingSha256 !== sourceImageBindingSha256(request) ||
      receipt.object.objectKey !==
        `sha256/${request.expectedSha256.slice(0, 2)}/${request.expectedSha256}` ||
      receipt.object.sha256 !== request.expectedSha256 ||
      receipt.object.byteSize !== request.expectedByteSize ||
      receipt.receiptSha256 !== sourceImageReceiptSha256(receipt)
    ) {
      throw new MediaStoreError("corrupt");
    }
  }

  private async putObject(
    request: SourceImageWriteRequestV1,
    bytes: Buffer,
    evidence: DecodedSourceImageEvidence,
    now: () => Date,
  ): Promise<SourceImageObjectEvidenceV1> {
    const digest = request.expectedSha256;
    const objectPath = this.objectPath(digest);
    const metadataPath = this.objectMetadataPath(digest);
    await this.ensurePrivateDirectory(dirname(objectPath));
    await this.ensurePrivateDirectory(dirname(metadataPath));
    if (!(await this.writeAtomicExclusive(objectPath, bytes))) {
      const existing = await this.readFile(objectPath, this.maximumObjectBytes);
      if (!existing.equals(bytes) || sha256(existing) !== digest) {
        throw new MediaStoreError("corrupt");
      }
    }
    const candidate = SourceImageObjectEvidenceV1Schema.parse({
      schemaVersion: 1,
      objectKey: `sha256/${digest.slice(0, 2)}/${digest}`,
      sha256: digest,
      byteSize: bytes.length,
      ...evidence,
      verifiedAt: now().toISOString(),
    });
    const metadataBytes = this.jsonBytes(candidate);
    let stable = candidate;
    if (!(await this.writeAtomicExclusive(metadataPath, metadataBytes))) {
      let existing: SourceImageObjectEvidenceV1;
      try {
        existing = SourceImageObjectEvidenceV1Schema.parse(
          await this.readJson(metadataPath, MAX_LEDGER_RECORD_BYTES),
        );
      } catch (error) {
        if (error instanceof MediaStoreError) throw error;
        throw new MediaStoreError("corrupt");
      }
      if (!this.sameObjectEvidenceIgnoringTime(existing, candidate)) {
        throw new MediaStoreError("corrupt");
      }
      stable = existing;
    }
    const verified = await this.readVerifiedObject(digest);
    if (!this.sameObjectEvidence(verified.object, stable)) {
      throw new MediaStoreError("corrupt");
    }
    return stable;
  }

  private async persistReceipt(
    request: SourceImageWriteRequestV1,
    object: SourceImageObjectEvidenceV1,
  ): Promise<SourceImageReceiptV1> {
    const receiptBody = {
      schemaVersion: 1 as const,
      authority: request.authority,
      requestId: request.requestId,
      requestSha256: sourceImageRequestSha256(request),
      sourceBindingSha256: sourceImageBindingSha256(request),
      object,
    };
    const receipt = SourceImageReceiptV1Schema.parse({
      ...receiptBody,
      receiptSha256: sha256(canonicalJson(receiptBody)),
    });
    const receiptBytes = this.jsonBytes(receipt);
    const receiptPath = this.receiptPath(request.authority, request.requestId);
    if (!(await this.writeAtomicExclusive(receiptPath, receiptBytes))) {
      const existing = await this.readReceipt(request.authority, request.requestId);
      if (!existing || canonicalJson(existing) !== canonicalJson(receipt)) {
        throw new MediaStoreError("corrupt");
      }
      return existing;
    }
    return receipt;
  }

  private parseDecodedEvidence(input: DecodedSourceImageEvidence): DecodedSourceImageEvidence {
    return z
      .object({
        mimeType: z.enum(["image/jpeg", "image/png", "image/webp"]),
        width: z.number().int().positive().max(2_147_483_647),
        height: z.number().int().positive().max(2_147_483_647),
        canonicalPixelSha256: Sha256Schema,
        pixelDecoderSha256: Sha256Schema,
      })
      .strict()
      .parse(input);
  }

  private sameObjectEvidence(
    left: SourceImageObjectEvidenceV1,
    right: SourceImageObjectEvidenceV1,
  ): boolean {
    return canonicalJson(left) === canonicalJson(right);
  }

  private sameObjectEvidenceIgnoringTime(
    left: SourceImageObjectEvidenceV1,
    right: SourceImageObjectEvidenceV1,
  ): boolean {
    const { verifiedAt: _leftVerifiedAt, ...leftStable } = left;
    const { verifiedAt: _rightVerifiedAt, ...rightStable } = right;
    return canonicalJson(leftStable) === canonicalJson(rightStable);
  }

  private authorityDirectory(base: string, authority: SourceImageWriterAuthority): string {
    return join(base, AUTHORITY_DIRECTORIES[authority]);
  }

  private requestPath(authority: SourceImageWriterAuthority, requestId: string): string {
    return join(this.authorityDirectory(this.#requests, authority), `${requestId}.json`);
  }

  private receiptPath(authority: SourceImageWriterAuthority, requestId: string): string {
    return join(this.authorityDirectory(this.#receipts, authority), `${requestId}.json`);
  }

  private objectPath(digest: string): string {
    return join(this.#objects, digest.slice(0, 2), digest);
  }

  private objectMetadataPath(digest: string): string {
    return join(this.#objectMetadata, digest.slice(0, 2), `${digest}.json`);
  }

  private jsonBytes(value: unknown): Buffer {
    return Buffer.from(`${canonicalJson(value)}\n`, "utf8");
  }

  private async readJson(path: string, maximumBytes: number): Promise<unknown> {
    const bytes = await this.readFile(path, maximumBytes);
    try {
      const value = JSON.parse(bytes.toString("utf8")) as unknown;
      if (!bytes.equals(this.jsonBytes(value))) throw new Error("noncanonical JSON");
      return value;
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

  protected async readOptionalFile(
    path: string,
    maximumBytes: number,
  ): Promise<Buffer | undefined> {
    try {
      return await this.readFile(path, maximumBytes);
    } catch (error) {
      if (error instanceof MediaStoreError && error.code === "not_found") return undefined;
      throw error;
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

  private async assertCanonicalDataRoot(): Promise<void> {
    const stat = await lstat(this.dataRoot).catch(() => undefined);
    if (
      !stat?.isDirectory() ||
      stat.isSymbolicLink() ||
      await realpath(this.dataRoot) !== this.dataRoot
    ) {
      throw new Error("media gateway data root must be an existing real directory");
    }
    await this.assertPrivateDirectory(this.dataRoot);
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
      throw new Error("media gateway source-image storage directory is not private");
    }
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

  private async recoverAndValidateOwnedTree(): Promise<void> {
    await this.validateContainerDirectory(this.#root, [
      "requests",
      "receipts",
      "objects",
      "object-metadata",
    ]);
    await this.validateContainerDirectory(
      this.#requests,
      Object.values(AUTHORITY_DIRECTORIES),
    );
    await this.validateContainerDirectory(
      this.#receipts,
      Object.values(AUTHORITY_DIRECTORIES),
    );
    await this.validateContainerDirectory(this.#objectsRoot, ["sha256"]);
    await this.validateContainerDirectory(this.#objectMetadataRoot, ["sha256"]);
    for (const authority of Object.keys(AUTHORITY_DIRECTORIES) as SourceImageWriterAuthority[]) {
      await this.validateLeafDirectory(
        this.authorityDirectory(this.#requests, authority),
        REQUEST_FILE_PATTERN,
      );
      await this.validateLeafDirectory(
        this.authorityDirectory(this.#receipts, authority),
        REQUEST_FILE_PATTERN,
      );
    }
    await this.validatePrefixTree(this.#objects, OBJECT_FILE_PATTERN);
    await this.validatePrefixTree(this.#objectMetadata, OBJECT_METADATA_FILE_PATTERN);
  }

  private async validateContainerDirectory(
    path: string,
    expectedNames: readonly string[],
  ): Promise<void> {
    const expected = new Set(expectedNames);
    const seen = new Set<string>();
    for (const entry of await readdir(path, { withFileTypes: true })) {
      if (
        !expected.has(entry.name) ||
        seen.has(entry.name) ||
        !entry.isDirectory() ||
        entry.isSymbolicLink()
      ) {
        throw new MediaStoreError("corrupt");
      }
      seen.add(entry.name);
      await this.assertPrivateDirectory(join(path, entry.name));
    }
    if (seen.size !== expected.size) throw new MediaStoreError("corrupt");
  }

  private async validatePrefixTree(base: string, filePattern: RegExp): Promise<void> {
    await this.removeTemporaryFiles(base);
    for (const entry of await readdir(base, { withFileTypes: true })) {
      if (!/^[a-f0-9]{2}$/u.test(entry.name) || !entry.isDirectory() || entry.isSymbolicLink()) {
        throw new MediaStoreError("corrupt");
      }
      const prefixPath = join(base, entry.name);
      await this.assertPrivateDirectory(prefixPath);
      await this.validateLeafDirectory(prefixPath, filePattern, entry.name);
    }
  }

  private async validateLeafDirectory(
    path: string,
    filePattern: RegExp,
    expectedPrefix?: string,
  ): Promise<void> {
    await this.removeTemporaryFiles(path);
    for (const entry of await readdir(path, { withFileTypes: true })) {
      const digestName = entry.name.endsWith(".json") ? entry.name.slice(0, -5) : entry.name;
      if (
        !filePattern.test(entry.name) ||
        (expectedPrefix !== undefined && !digestName.startsWith(expectedPrefix)) ||
        !entry.isFile() ||
        entry.isSymbolicLink()
      ) {
        throw new MediaStoreError("corrupt");
      }
      await this.assertPrivateFile(join(path, entry.name));
    }
  }

  private async removeTemporaryFiles(path: string): Promise<void> {
    let changed = false;
    for (const entry of await readdir(path, { withFileTypes: true })) {
      if (!TEMPORARY_FILE_PATTERN.test(entry.name)) continue;
      const temporaryPath = join(path, entry.name);
      await this.assertPrivateFile(temporaryPath, true);
      await unlink(temporaryPath);
      changed = true;
    }
    if (changed) await this.syncDirectory(path);
  }

  private async assertPrivateFile(path: string, exactMode = false): Promise<void> {
    const stat = await lstat(path);
    const currentUid = process.getuid?.();
    if (
      !stat.isFile() ||
      stat.isSymbolicLink() ||
      (exactMode ? (stat.mode & 0o777) !== 0o600 : (stat.mode & 0o077) !== 0) ||
      (currentUid !== undefined && stat.uid !== currentUid)
    ) {
      throw new MediaStoreError("corrupt");
    }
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

  private errorCode(error: unknown): string | undefined {
    return typeof error === "object" && error !== null && "code" in error
      ? String((error as { code?: unknown }).code)
      : undefined;
  }
}
