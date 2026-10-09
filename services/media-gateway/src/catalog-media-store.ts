import { activityPage, type ActivityTask, type ActivityQuery } from "./activity-contract.js";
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
  CatalogMediaCopyRequestIdSchema,
  CatalogMediaCopyReceiptV1Schema,
  CatalogMediaCopyRequestV1Schema,
  type CatalogMediaCopyReceiptV1,
  type CatalogMediaCopyRequestV1,
} from "@topomare/rockdb-contracts";
import { z } from "zod";
import { decodeImageEvidence } from "./decoder.js";
import { CatalogStoreError } from "./catalog-store-error.js";
import { CatalogCopyAttemptSchema, type CatalogCopyAttempt } from "./catalog-copy-attempt.js";

const Sha256Schema = z.string().regex(/^[a-f0-9]{64}$/u);
const MAX_LEDGER_RECORD_BYTES = 65_536;
const TEMPORARY_FILE_PATTERN =
  /^\.tmp-[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;
const REQUEST_FILE_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.json$/u;
const OBJECT_FILE_PATTERN = /^[a-f0-9]{64}$/u;

export interface VerifiedCatalogSource {
  bytes: Buffer;
  mimeType: "image/jpeg" | "image/png" | "image/webp";
  width: number;
  height: number;
  canonicalPixelSha256: string;
  pixelDecoderSha256: string;
}

export type CatalogPhysicalObjectState =
  | { state: "ABSENT" }
  | { state: "PRESENT"; bytes: Buffer };

function sha256(value: string | Buffer): string {
  return createHash("sha256").update(value).digest("hex");
}

export function catalogMediaCopyRequestSha256(request: CatalogMediaCopyRequestV1): string {
  return sha256(canonicalJson(CatalogMediaCopyRequestV1Schema.parse(request)));
}

export function catalogMediaCopyReceiptSha256(receipt: CatalogMediaCopyReceiptV1): string {
  const parsed = CatalogMediaCopyReceiptV1Schema.parse(receipt);
  const { receiptSha256: _receiptSha256, ...body } = parsed;
  return sha256(canonicalJson(body));
}

export class CatalogMediaStore {
  readonly #root: string;
  readonly #requests: string;
  readonly #receipts: string;
  readonly #objects: string;
  readonly #attempts: string;
  readonly #operations = new Map<string, Promise<void>>();

  constructor(
    private readonly dataRoot: string,
    private readonly maximumObjectBytes: number,
    private readonly maximumPixels: number,
  ) {
    this.#root = join(dataRoot, "catalog");
    this.#requests = join(this.#root, "copy-requests");
    this.#receipts = join(this.#root, "copy-receipts");
    this.#objects = join(this.#root, "sha256");
    this.#attempts = join(this.#root, "copy-attempts");
  }

  async initialize(): Promise<void> {
    await this.assertCanonicalDataRoot();
    for (const path of [this.#root, this.#requests, this.#receipts, this.#objects, this.#attempts]) {
      await this.ensurePrivateDirectory(path);
    }
    await this.recoverAndValidateOwnedTree();
  }

  async assertReady(): Promise<void> {
    await this.assertCanonicalDataRoot();
    for (const path of [this.#root, this.#requests, this.#receipts, this.#objects, this.#attempts]) {
      await this.assertPrivateDirectory(path);
    }
  }

  async withRequestLock<T>(requestIdInput: string, operation: () => Promise<T>): Promise<T> {
    const requestId = CatalogMediaCopyRequestIdSchema.parse(requestIdInput);
    const previous = this.#operations.get(requestId) ?? Promise.resolve();
    let release = (): void => undefined;
    const current = new Promise<void>((resolve) => {
      release = resolve;
    });
    this.#operations.set(requestId, current);
    await previous;
    try {
      return await operation();
    } finally {
      release();
      if (this.#operations.get(requestId) === current) this.#operations.delete(requestId);
    }
  }

  async prepareRequest(
    requestInput: CatalogMediaCopyRequestV1,
  ): Promise<CatalogMediaCopyRequestV1> {
    const request = CatalogMediaCopyRequestV1Schema.parse(requestInput);
    CatalogMediaCopyRequestIdSchema.parse(request.requestId);
    const requestBytes = this.jsonBytes(request);
    const path = this.requestPath(request.requestId);
    if (!(await this.writeAtomicExclusive(path, requestBytes))) {
      await this.assertExactFile(path, requestBytes, MAX_LEDGER_RECORD_BYTES);
    }
    return request;
  }

  async readRequest(requestIdInput: string): Promise<CatalogMediaCopyRequestV1 | undefined> {
    const requestId = CatalogMediaCopyRequestIdSchema.parse(requestIdInput);
    try {
      const request = CatalogMediaCopyRequestV1Schema.parse(
        await this.readJson(this.requestPath(requestId), MAX_LEDGER_RECORD_BYTES),
      );
      if (request.requestId !== requestId) throw new CatalogStoreError("corrupt");
      return request;
    } catch (error) {
      if (error instanceof CatalogStoreError && error.code === "not_found") return undefined;
      if (error instanceof CatalogStoreError) throw error;
      throw new CatalogStoreError("corrupt");
    }
  }

  async readReceipt(requestIdInput: string): Promise<CatalogMediaCopyReceiptV1 | undefined> {
    const requestId = CatalogMediaCopyRequestIdSchema.parse(requestIdInput);
    try {
      const receipt = CatalogMediaCopyReceiptV1Schema.parse(
        await this.readJson(this.receiptPath(requestId), MAX_LEDGER_RECORD_BYTES),
      );
      if (
        receipt.requestId !== requestId ||
        receipt.receiptSha256 !== catalogMediaCopyReceiptSha256(receipt)
      ) {
        throw new CatalogStoreError("corrupt");
      }
      return receipt;
    } catch (error) {
      if (error instanceof CatalogStoreError && error.code === "not_found") return undefined;
      if (error instanceof CatalogStoreError) throw error;
      throw new CatalogStoreError("corrupt");
    }
  }

  async activity(query: ActivityQuery) {
    await this.assertReady();
    const entries = await readdir(this.#requests, { withFileTypes: true });
    if (entries.length > 20000) throw new CatalogStoreError("corrupt");
    const tasks: ActivityTask[] = [];
    for (const entry of entries) {
      if (TEMPORARY_FILE_PATTERN.test(entry.name)) continue;
      if (!entry.isFile() || entry.isSymbolicLink() || !REQUEST_FILE_PATTERN.test(entry.name)) throw new CatalogStoreError("corrupt");
      const id = entry.name.slice(0, -5);
      if (query.id && query.id !== `catalog:copy:${id}`) continue;
      const request = await this.readRequest(id);
      if (!request) throw new CatalogStoreError("corrupt");
      const receipt = await this.readReceipt(id);
      const attempt = await this.readLatestAttempt(request);
      const createdAt = (await lstat(join(this.#requests, entry.name))).mtime.toISOString();
      tasks.push({ id: `catalog:copy:${id}`, source: "catalog", activity: "catalog-media", executor: "rockdb-media-copy",
        title: `Catalog media · ${request.topoLocalRef}`.slice(0,240), kind: "member",
        state: receipt ? "succeeded" : attempt?.status === "terminal_failure" ? "failed" : attempt?.retryAfter && Date.parse(attempt.retryAfter)>Date.now() ? "retrying" : "waiting",
        createdAt, updatedAt: receipt?.verifiedAt ?? attempt?.attemptedAt ?? createdAt,
        startedAt: null, completedAt: receipt?.verifiedAt ?? (attempt?.status === "terminal_failure" ? attempt.attemptedAt : null),
        heartbeatAt: null, stage: null, progress: null, reason: receipt ? null : attempt?.errorCode ?? null,
        retryAt: receipt ? null : attempt?.retryAfter ?? null, attempts: attempt?.attempt ?? 0, path: "/" });
    }
    return activityPage("catalog", tasks, query);
  }

  async listPendingRequests(limit = 100, now: () => Date = () => new Date()): Promise<CatalogMediaCopyRequestV1[]> {
    if (!Number.isInteger(limit) || limit < 1 || limit > 100) {
      throw new Error("pending media-copy limit must be between 1 and 100");
    }
    await this.assertReady();
    const pending: CatalogMediaCopyRequestV1[] = [];
    const entries = (await readdir(this.#requests, { withFileTypes: true }))
      .sort((left, right) => left.name.localeCompare(right.name));
    for (const entry of entries) {
      if (TEMPORARY_FILE_PATTERN.test(entry.name)) continue;
      if (!entry.isFile() || entry.isSymbolicLink() || !REQUEST_FILE_PATTERN.test(entry.name)) {
        throw new CatalogStoreError("corrupt");
      }
      const requestId = entry.name.slice(0, -5);
      const request = await this.readRequest(requestId);
      if (!request) throw new CatalogStoreError("corrupt");
      if (!(await this.readReceipt(requestId))) {
        const lastAttempt = await this.readLatestAttempt(request);
        if (!lastAttempt || (lastAttempt.status === "retryable_failure" &&
            Date.parse(lastAttempt.retryAfter!) <= now().getTime())) pending.push(request);
      }
      if (pending.length === limit) break;
    }
    return pending;
  }

  async readLatestAttempt(request: CatalogMediaCopyRequestV1): Promise<CatalogCopyAttempt | undefined> {
    const directory = join(this.#attempts, CatalogMediaCopyRequestIdSchema.parse(request.requestId));
    const metadata = await lstat(directory).catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return undefined;
      throw error;
    });
    if (!metadata) return undefined;
    await this.assertPrivateDirectory(directory);
    const names: string[] = [];
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      if (TEMPORARY_FILE_PATTERN.test(entry.name)) continue;
      if (!entry.isFile() || entry.isSymbolicLink() || !/^[0-9]{8}\.json$/u.test(entry.name)) {
        throw new CatalogStoreError("corrupt");
      }
      names.push(entry.name);
    }
    const last = names.sort().at(-1);
    if (!last) return undefined;
    const parsed = CatalogCopyAttemptSchema.safeParse(await this.readJson(join(directory, last), 8_192));
    if (!parsed.success || parsed.data.requestId !== request.requestId ||
        parsed.data.requestSha256 !== catalogMediaCopyRequestSha256(request) ||
        parsed.data.attempt !== Number(last.slice(0, 8))) throw new CatalogStoreError("corrupt");
    return parsed.data;
  }

  async recordFailedAttempt(request: CatalogMediaCopyRequestV1, input: CatalogCopyAttempt): Promise<void> {
    const attempt = CatalogCopyAttemptSchema.parse(input);
    const retained = await this.readRequest(request.requestId);
    const latest = await this.readLatestAttempt(request);
    if (!retained || canonicalJson(retained) !== canonicalJson(request) ||
        attempt.requestId !== request.requestId ||
        attempt.requestSha256 !== catalogMediaCopyRequestSha256(request) ||
        attempt.attempt !== (latest?.attempt ?? 0) + 1) throw new CatalogStoreError("conflict");
    const directory = join(this.#attempts, request.requestId);
    await this.ensurePrivateDirectory(directory);
    const path = join(directory, `${String(attempt.attempt).padStart(8, "0")}.json`);
    if (!(await this.writeAtomicExclusive(path, this.jsonBytes(attempt)))) throw new CatalogStoreError("conflict");
  }

  async copyPrepared(
    requestInput: CatalogMediaCopyRequestV1,
    sourceInput: VerifiedCatalogSource,
    verifierId: string,
    now: () => Date = () => new Date(),
  ): Promise<CatalogMediaCopyReceiptV1> {
    const request = CatalogMediaCopyRequestV1Schema.parse(requestInput);
    const source = this.parseSource(sourceInput);
    return this.withRequestLock(request.requestId, async () => {
      const retainedRequest = await this.readRequest(request.requestId);
      if (!retainedRequest || canonicalJson(retainedRequest) !== canonicalJson(request)) {
        throw new CatalogStoreError(retainedRequest ? "conflict" : "corrupt");
      }
      this.assertSourceMatchesRequest(request, source);

      const replay = await this.readReceipt(request.requestId);
      if (replay) {
        this.assertReceiptMatchesRequest(replay, request, verifierId);
        await this.assertDestinationMatchesReceipt(replay, source);
        return replay;
      }

      const objectPath = this.objectPath(request.source.sha256);
      await this.ensurePrivateDirectory(dirname(objectPath));
      if (!(await this.writeAtomicExclusive(objectPath, source.bytes))) {
        await this.assertExactFile(objectPath, source.bytes, this.maximumObjectBytes);
      }

      const body = {
        schemaVersion: 1 as const,
        requestId: request.requestId,
        requestSha256: catalogMediaCopyRequestSha256(request),
        catalogObjectKey:
          `catalog/sha256/${request.source.sha256.slice(0, 2)}/${request.source.sha256}`,
        sha256: request.source.sha256,
        byteSize: source.bytes.length,
        mimeType: source.mimeType,
        width: source.width,
        height: source.height,
        canonicalPixelSha256: source.canonicalPixelSha256,
        pixelDecoderSha256: source.pixelDecoderSha256,
        verifierId,
        verifiedAt: now().toISOString(),
      };
      const receipt = CatalogMediaCopyReceiptV1Schema.parse({
        ...body,
        receiptSha256: sha256(canonicalJson(body)),
      });
      await this.assertDestinationMatchesReceipt(receipt, source);
      const receiptBytes = this.jsonBytes(receipt);
      if (!(await this.writeAtomicExclusive(this.receiptPath(request.requestId), receiptBytes))) {
        const existing = await this.readReceipt(request.requestId);
        if (!existing || canonicalJson(existing) !== canonicalJson(receipt)) {
          throw new CatalogStoreError("corrupt");
        }
        return existing;
      }
      return receipt;
    });
  }

  async replayPrepared(
    requestInput: CatalogMediaCopyRequestV1,
    verifierId: string,
  ): Promise<CatalogMediaCopyReceiptV1 | undefined> {
    const request = CatalogMediaCopyRequestV1Schema.parse(requestInput);
    return this.withRequestLock(request.requestId, async () => {
      const retainedRequest = await this.readRequest(request.requestId);
      if (!retainedRequest || canonicalJson(retainedRequest) !== canonicalJson(request)) {
        throw new CatalogStoreError(retainedRequest ? "conflict" : "corrupt");
      }
      const receipt = await this.readReceipt(request.requestId);
      if (!receipt) return undefined;
      this.assertReceiptMatchesRequest(receipt, request, verifierId);
      if (!(await this.inspectObjectPresence(receipt.sha256, receipt.byteSize))) throw new CatalogStoreError("corrupt");
      return receipt;
    });
  }

  async inspectObjectPresence(sha256Input: string, expectedBytes?: number): Promise<boolean> {
    const digestInput = Sha256Schema.parse(sha256Input);
    const handle = await open(this.objectPath(digestInput), constants.O_RDONLY | constants.O_NOFOLLOW)
      .catch((error: NodeJS.ErrnoException) => {
        if (error.code === "ENOENT") return undefined;
        throw error;
      });
    if (!handle) return false;
    try {
      const before = await handle.stat({ bigint: true });
      if (!before.isFile() || before.size < 1n ||
          (expectedBytes !== undefined && before.size !== BigInt(expectedBytes)) ||
          before.size > BigInt(this.maximumObjectBytes) || (before.mode & 0o077n) !== 0n ||
          (process.getuid && before.uid !== BigInt(process.getuid()))) throw new CatalogStoreError("corrupt");
      const byteSize = Number(before.size);
      const digest = createHash("sha256");
      const buffer = Buffer.alloc(65_536);
      let position = 0;
      while (position < byteSize) {
        const { bytesRead } = await handle.read(buffer, 0, Math.min(buffer.length, byteSize - position), position);
        if (bytesRead === 0) throw new CatalogStoreError("corrupt");
        digest.update(buffer.subarray(0, bytesRead));
        position += bytesRead;
      }
      const after = await handle.stat({ bigint: true });
      if (before.size !== after.size || before.mtimeNs !== after.mtimeNs || before.ctimeNs !== after.ctimeNs ||
          digest.digest("hex") !== digestInput) throw new CatalogStoreError("corrupt");
      return true;
    } finally {
      await handle.close();
    }
  }

  async inspectObject(sha256Input: string): Promise<CatalogPhysicalObjectState> {
    const digest = Sha256Schema.parse(sha256Input);
    const bytes = await this.readOptionalFile(this.objectPath(digest), this.maximumObjectBytes);
    if (!bytes) return { state: "ABSENT" };
    if (sha256(bytes) !== digest) throw new CatalogStoreError("corrupt");
    return { state: "PRESENT", bytes };
  }

  assertReceiptMatchesRequest(
    receiptInput: CatalogMediaCopyReceiptV1,
    requestInput: CatalogMediaCopyRequestV1,
    verifierId?: string,
  ): void {
    const receipt = CatalogMediaCopyReceiptV1Schema.parse(receiptInput);
    const request = CatalogMediaCopyRequestV1Schema.parse(requestInput);
    if (
      receipt.requestId !== request.requestId ||
      receipt.requestSha256 !== catalogMediaCopyRequestSha256(request) ||
      receipt.catalogObjectKey !==
        `catalog/sha256/${request.source.sha256.slice(0, 2)}/${request.source.sha256}` ||
      receipt.sha256 !== request.source.sha256 ||
      receipt.byteSize !== request.source.byteSize ||
      receipt.mimeType !== request.source.mimeType ||
      (verifierId !== undefined && receipt.verifierId !== verifierId) ||
      receipt.receiptSha256 !== catalogMediaCopyReceiptSha256(receipt) ||
      (request.source.kind !== "DRAWPILE_TOPO_PNG" && request.source.kind !== "DRAWPILE_REVISION_PNG" &&
        (receipt.width !== request.source.width ||
          receipt.height !== request.source.height ||
          receipt.canonicalPixelSha256 !== request.source.canonicalPixelSha256 ||
          receipt.pixelDecoderSha256 !== request.source.pixelDecoderSha256))
    ) {
      throw new CatalogStoreError("corrupt");
    }
  }

  private assertSourceMatchesRequest(
    request: CatalogMediaCopyRequestV1,
    source: VerifiedCatalogSource,
  ): void {
    if (
      source.bytes.length <= 0 ||
      source.bytes.length > this.maximumObjectBytes ||
      source.bytes.length !== request.source.byteSize ||
      sha256(source.bytes) !== request.source.sha256 ||
      source.mimeType !== request.source.mimeType ||
      (request.source.kind !== "DRAWPILE_TOPO_PNG" && request.source.kind !== "DRAWPILE_REVISION_PNG" &&
        (source.width !== request.source.width ||
          source.height !== request.source.height ||
          source.canonicalPixelSha256 !== request.source.canonicalPixelSha256 ||
          source.pixelDecoderSha256 !== request.source.pixelDecoderSha256))
    ) {
      throw new CatalogStoreError("conflict");
    }
  }

  private async assertDestinationMatchesReceipt(
    receipt: CatalogMediaCopyReceiptV1,
    source: VerifiedCatalogSource,
  ): Promise<void> {
    const state = await this.assertRetainedDestinationMatchesReceipt(receipt);
    if (
      !state.bytes.equals(source.bytes) ||
      receipt.mimeType !== source.mimeType ||
      receipt.width !== source.width ||
      receipt.height !== source.height ||
      receipt.canonicalPixelSha256 !== source.canonicalPixelSha256 ||
      receipt.pixelDecoderSha256 !== source.pixelDecoderSha256
    ) {
      throw new CatalogStoreError("corrupt");
    }
  }

  private async assertRetainedDestinationMatchesReceipt(
    receipt: CatalogMediaCopyReceiptV1,
  ): Promise<Extract<CatalogPhysicalObjectState, { state: "PRESENT" }>> {
    const state = await this.inspectObject(receipt.sha256);
    if (state.state !== "PRESENT") throw new CatalogStoreError("corrupt");
    let decoded;
    try {
      decoded = await decodeImageEvidence(state.bytes, this.maximumPixels);
    } catch {
      throw new CatalogStoreError("corrupt");
    }
    if (
      receipt.byteSize !== state.bytes.length ||
      decoded.mimeType !== receipt.mimeType ||
      decoded.width !== receipt.width ||
      decoded.height !== receipt.height ||
      decoded.canonicalPixelSha256 !== receipt.canonicalPixelSha256 ||
      decoded.pixelDecoderSha256 !== receipt.pixelDecoderSha256
    ) {
      throw new CatalogStoreError("corrupt");
    }
    return state;
  }

  private parseSource(input: VerifiedCatalogSource): VerifiedCatalogSource {
    return z
      .object({
        bytes: z.instanceof(Buffer),
        mimeType: z.enum(["image/jpeg", "image/png", "image/webp"]),
        width: z.number().int().positive().max(2_147_483_647),
        height: z.number().int().positive().max(2_147_483_647),
        canonicalPixelSha256: Sha256Schema,
        pixelDecoderSha256: Sha256Schema,
      })
      .strict()
      .parse(input);
  }

  private requestPath(requestId: string): string {
    return join(this.#requests, `${requestId}.json`);
  }

  private receiptPath(requestId: string): string {
    return join(this.#receipts, `${requestId}.json`);
  }

  private objectPath(digest: string): string {
    return join(this.#objects, digest.slice(0, 2), digest);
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
      throw new CatalogStoreError("corrupt");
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
        throw new CatalogStoreError("corrupt");
      }
      return await handle.readFile();
    } catch (error) {
      if (this.errorCode(error) === "ENOENT") throw new CatalogStoreError("not_found");
      throw error;
    } finally {
      await handle?.close().catch(() => undefined);
    }
  }

  private async readOptionalFile(path: string, maximumBytes: number): Promise<Buffer | undefined> {
    try {
      return await this.readFile(path, maximumBytes);
    } catch (error) {
      if (error instanceof CatalogStoreError && error.code === "not_found") return undefined;
      throw error;
    }
  }

  private async assertExactFile(path: string, expected: Buffer, maximumBytes: number): Promise<void> {
    const actual = await this.readFile(path, maximumBytes);
    if (!actual.equals(expected)) throw new CatalogStoreError("conflict");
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
      (await realpath(this.dataRoot)) !== this.dataRoot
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
      throw new Error("media gateway Catalog storage directory is not private");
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
      "copy-requests",
      "copy-receipts",
      "sha256",
      "copy-attempts",
    ]);
    await this.validateLeafDirectory(this.#requests, REQUEST_FILE_PATTERN);
    await this.validateLeafDirectory(this.#receipts, REQUEST_FILE_PATTERN);
    await this.validatePrefixTree(this.#objects);
    for (const entry of await readdir(this.#attempts, { withFileTypes: true })) {
      if (!entry.isDirectory() || entry.isSymbolicLink() ||
          !CatalogMediaCopyRequestIdSchema.safeParse(entry.name).success) throw new CatalogStoreError("corrupt");
      const directory = join(this.#attempts, entry.name);
      await this.assertPrivateDirectory(directory);
      await this.validateLeafDirectory(directory, /^[0-9]{8}\.json$/u);
    }
  }

  private async validateContainerDirectory(path: string, expectedNames: readonly string[]) {
    const expected = new Set(expectedNames);
    const seen = new Set<string>();
    for (const entry of await readdir(path, { withFileTypes: true })) {
      if (
        !expected.has(entry.name) ||
        seen.has(entry.name) ||
        !entry.isDirectory() ||
        entry.isSymbolicLink()
      ) {
        throw new CatalogStoreError("corrupt");
      }
      seen.add(entry.name);
      await this.assertPrivateDirectory(join(path, entry.name));
    }
    if (seen.size !== expected.size) throw new CatalogStoreError("corrupt");
  }

  private async validatePrefixTree(base: string): Promise<void> {
    for (const entry of await readdir(base, { withFileTypes: true })) {
      if (TEMPORARY_FILE_PATTERN.test(entry.name)) continue;
      if (!/^[a-f0-9]{2}$/u.test(entry.name) || !entry.isDirectory() || entry.isSymbolicLink()) {
        throw new CatalogStoreError("corrupt");
      }
      const prefixPath = join(base, entry.name);
      await this.assertPrivateDirectory(prefixPath);
      await this.validateLeafDirectory(prefixPath, OBJECT_FILE_PATTERN, entry.name);
    }
  }

  private async validateLeafDirectory(
    path: string,
    pattern: RegExp,
    expectedPrefix?: string,
  ): Promise<void> {
    for (const entry of await readdir(path, { withFileTypes: true })) {
      // A second process may be committing this file. Only offline reconciliation
      // may collect abandoned temporaries; concurrent startup never unlinks them.
      if (TEMPORARY_FILE_PATTERN.test(entry.name)) continue;
      const name = entry.name.endsWith(".json") ? entry.name.slice(0, -5) : entry.name;
      if (
        !pattern.test(entry.name) ||
        (expectedPrefix !== undefined && !name.startsWith(expectedPrefix)) ||
        !entry.isFile() ||
        entry.isSymbolicLink()
      ) {
        throw new CatalogStoreError("corrupt");
      }
      await this.assertPrivateFile(join(path, entry.name));
    }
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
      throw new CatalogStoreError("corrupt");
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
