import { createHash, randomBytes } from "node:crypto";
import { constants, type Stats } from "node:fs";
import {
  link,
  lstat,
  open,
  unlink,
  type FileHandle,
} from "node:fs/promises";
import { basename, dirname, isAbsolute, normalize, sep } from "node:path";
import { TextDecoder } from "node:util";

const SHA256_PATTERN = /^[a-f0-9]{64}$/u;
const PRIVATE_DIRECTORY_FORBIDDEN_MODE = 0o077;
const PRIVATE_FILE_MODE = 0o600;
const TEMPORARY_NAME_ATTEMPTS = 8;
const MAXIMUM_ALLOWED_INPUT_BYTES = 1024 * 1024 * 1024;

export interface SecureArtifactWriteInput {
  path: string;
  canonicalPayload: string;
  expectedSha256: string;
}

export interface SecureArtifactWriteResult {
  sha256: string;
  byteLength: number;
}

export interface SecureArtifactReadInput {
  path: string;
  maximumBytes: number;
}

export interface SecureArtifactReadResult extends SecureArtifactWriteResult {
  canonicalPayload: string;
}

export type SecureArtifactWriterErrorCode =
  | "INVALID_ARTIFACT_PATH"
  | "INVALID_ARTIFACT_LIMIT"
  | "INVALID_CANONICAL_PAYLOAD"
  | "INVALID_EXPECTED_SHA256"
  | "ARTIFACT_DIGEST_MISMATCH"
  | "INSECURE_INPUT_ARTIFACT"
  | "INSECURE_OUTPUT_DIRECTORY"
  | "ARTIFACT_ALREADY_EXISTS"
  | "ARTIFACT_WRITE_FAILED";

export class SecureArtifactWriterError extends Error {
  override readonly name = "SecureArtifactWriterError";

  constructor(
    readonly code: SecureArtifactWriterErrorCode,
    message: string,
  ) {
    super(message);
  }
}

/**
 * Read exact UTF-8 bytes from an owner-private regular file without following
 * a final-component symlink. The digest always describes the bytes read here;
 * callers must still validate the artifact's canonical structure.
 */
export async function readPrivateCanonicalArtifact(
  input: SecureArtifactReadInput,
): Promise<SecureArtifactReadResult> {
  const artifactPath = validateArtifactPath(input?.path);
  const maximumBytes = validateMaximumBytes(input?.maximumBytes);
  let handle: FileHandle | undefined;
  try {
    const beforePath = await lstat(artifactPath);
    if (!isSecurePrivateFile(beforePath, maximumBytes)) {
      throw insecureInputArtifact();
    }
    handle = await open(
      artifactPath,
      constants.O_RDONLY | constants.O_NOFOLLOW,
    );
    const beforeRead = await handle.stat();
    if (
      !isSecurePrivateFile(beforeRead, maximumBytes) ||
      beforePath.dev !== beforeRead.dev ||
      beforePath.ino !== beforeRead.ino
    ) {
      throw insecureInputArtifact();
    }

    const bytes = await handle.readFile();
    const afterRead = await handle.stat();
    if (
      !sameStableFile(beforeRead, afterRead) ||
      bytes.byteLength !== afterRead.size ||
      bytes.byteLength <= 0 ||
      bytes.byteLength > maximumBytes
    ) {
      throw insecureInputArtifact();
    }

    let canonicalPayload: string;
    try {
      canonicalPayload = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    } catch {
      throw insecureInputArtifact();
    }
    if (canonicalPayload.includes("\0")) {
      throw insecureInputArtifact();
    }
    return {
      canonicalPayload,
      sha256: createHash("sha256").update(bytes).digest("hex"),
      byteLength: bytes.byteLength,
    };
  } catch (error) {
    if (error instanceof SecureArtifactWriterError) {
      throw error;
    }
    throw insecureInputArtifact();
  } finally {
    await handle?.close().catch(() => undefined);
  }
}

/**
 * Publish canonical evidence bytes exactly once into an owner-private directory.
 * The final name appears only after the complete file has been flushed to disk.
 */
export async function writeNewPrivateArtifact(
  input: SecureArtifactWriteInput,
): Promise<SecureArtifactWriteResult> {
  const [result] = await writeNewPrivateArtifacts([input]);
  if (result === undefined) {
    throw artifactWriteFailed();
  }
  return result;
}

/**
 * Validate the complete publication boundary before beginning an operation
 * whose result will later be published with writeNewPrivateArtifact. The
 * writer repeats these checks at publication time so a raced destination is
 * still never overwritten.
 */
export async function preflightNewPrivateArtifactDestination(
  path: string,
): Promise<void> {
  const artifactPath = validateArtifactPath(path);
  const directoryHandle = await openPrivateDirectory(dirname(artifactPath));
  try {
    await preflightDestinations([artifactPath]);
  } finally {
    await directoryHandle.close().catch(() => undefined);
  }
}

/**
 * Publish a related artifact set with coordinated preflight and rollback. All
 * destinations are checked before publication; if any hard-link publication
 * then fails, every name created by this call is removed.
 */
export async function writeNewPrivateArtifacts(
  inputs: readonly SecureArtifactWriteInput[],
): Promise<SecureArtifactWriteResult[]> {
  if (inputs.length === 0) {
    throw artifactWriteFailed();
  }
  const prepared = inputs.map(prepareWriteInput);
  if (new Set(prepared.map((input) => input.path)).size !== prepared.length) {
    throw new SecureArtifactWriterError(
      "INVALID_ARTIFACT_PATH",
      "Artifact destinations must be distinct exact absolute file paths.",
    );
  }

  const directoryHandles = new Map<string, FileHandle>();
  const temporaryArtifacts: Array<{
    path: string;
    handle: FileHandle;
    finalPath: string;
    published: boolean;
  }> = [];
  let failure: unknown;
  try {
    for (const outputDirectory of new Set(prepared.map((input) => dirname(input.path)))) {
      directoryHandles.set(outputDirectory, await openPrivateDirectory(outputDirectory));
    }
    await preflightDestinations(prepared.map((input) => input.path));

    for (const input of prepared) {
      const temporary = await createTemporaryFile(dirname(input.path));
      temporaryArtifacts.push({
        path: temporary.path,
        handle: temporary.handle,
        finalPath: input.path,
        published: false,
      });
      await temporary.handle.chmod(PRIVATE_FILE_MODE);
      await temporary.handle.writeFile(input.canonicalPayload, "utf8");
      await temporary.handle.sync();
    }

    for (const temporary of temporaryArtifacts) {
      await link(temporary.path, temporary.finalPath);
      temporary.published = true;
    }
    await syncDirectories(directoryHandles);

    for (const temporary of temporaryArtifacts) {
      await unlink(temporary.path);
    }
    await syncDirectories(directoryHandles);
    await Promise.all(
      temporaryArtifacts.map((temporary) =>
        temporary.handle.close().catch(() => undefined),
      ),
    );
    temporaryArtifacts.length = 0;
    return prepared.map(({ sha256, byteLength }) => ({ sha256, byteLength }));
  } catch (error) {
    failure = error;
    for (const temporary of [...temporaryArtifacts].reverse()) {
      if (temporary.published) {
        await unlinkIfSameFile(temporary.finalPath, temporary.handle).catch(() => undefined);
      }
      await temporary.handle.close().catch(() => undefined);
      await unlink(temporary.path).catch(() => undefined);
    }
    await syncDirectories(directoryHandles).catch(() => undefined);
  } finally {
    await Promise.all(
      [...directoryHandles.values()].map((handle) => handle.close().catch(() => undefined)),
    );
  }

  if (failure instanceof SecureArtifactWriterError) {
    throw failure;
  }
  if (hasErrorCode(failure, "EEXIST")) {
    throw new SecureArtifactWriterError(
      "ARTIFACT_ALREADY_EXISTS",
      "An artifact destination already exists and no artifact was replaced.",
    );
  }
  throw artifactWriteFailed();
}

interface PreparedWriteInput {
  path: string;
  canonicalPayload: string;
  sha256: string;
  byteLength: number;
}

function prepareWriteInput(input: SecureArtifactWriteInput): PreparedWriteInput {
  const path = validateArtifactPath(input?.path);
  const canonicalPayload = validateCanonicalPayload(input?.canonicalPayload);
  const expectedSha256 = validateExpectedSha256(input?.expectedSha256);
  const sha256 = createHash("sha256").update(canonicalPayload, "utf8").digest("hex");
  if (sha256 !== expectedSha256) {
    throw new SecureArtifactWriterError(
      "ARTIFACT_DIGEST_MISMATCH",
      "A canonical artifact payload does not match its expected SHA-256 digest.",
    );
  }
  return {
    path,
    canonicalPayload,
    sha256,
    byteLength: Buffer.byteLength(canonicalPayload, "utf8"),
  };
}

function validateArtifactPath(value: unknown): string {
  if (
    typeof value !== "string" ||
    value.length === 0 ||
    value.includes("\0") ||
    !isAbsolute(value) ||
    normalize(value) !== value ||
    value.endsWith(sep) ||
    basename(value) === "." ||
    basename(value) === ".."
  ) {
    throw new SecureArtifactWriterError(
      "INVALID_ARTIFACT_PATH",
      "The artifact destination must be an exact absolute file path.",
    );
  }
  return value;
}

function validateMaximumBytes(value: unknown): number {
  if (
    typeof value !== "number" ||
    !Number.isSafeInteger(value) ||
    value <= 0 ||
    value > MAXIMUM_ALLOWED_INPUT_BYTES
  ) {
    throw new SecureArtifactWriterError(
      "INVALID_ARTIFACT_LIMIT",
      "A positive bounded private artifact size limit is required.",
    );
  }
  return value;
}

function validateCanonicalPayload(value: unknown): string {
  if (typeof value !== "string" || value.length === 0) {
    throw new SecureArtifactWriterError(
      "INVALID_CANONICAL_PAYLOAD",
      "A nonempty canonical artifact payload is required.",
    );
  }
  return value;
}

function validateExpectedSha256(value: unknown): string {
  if (typeof value !== "string" || !SHA256_PATTERN.test(value)) {
    throw new SecureArtifactWriterError(
      "INVALID_EXPECTED_SHA256",
      "An exact lowercase SHA-256 digest is required for artifact publication.",
    );
  }
  return value;
}

function isSecurePrivateFile(stats: Stats, maximumBytes: number): boolean {
  const effectiveUserId = typeof process.geteuid === "function" ? process.geteuid() : undefined;
  return (
    stats.isFile() &&
    !stats.isSymbolicLink() &&
    (stats.mode & PRIVATE_DIRECTORY_FORBIDDEN_MODE) === 0 &&
    (effectiveUserId === undefined || stats.uid === effectiveUserId) &&
    stats.size > 0 &&
    stats.size <= maximumBytes
  );
}

function sameStableFile(before: Stats, after: Stats): boolean {
  return (
    before.dev === after.dev &&
    before.ino === after.ino &&
    before.size === after.size &&
    before.mode === after.mode &&
    before.uid === after.uid &&
    before.mtimeMs === after.mtimeMs &&
    before.ctimeMs === after.ctimeMs
  );
}

async function preflightDestinations(paths: readonly string[]): Promise<void> {
  for (const path of paths) {
    try {
      await lstat(path);
      throw new SecureArtifactWriterError(
        "ARTIFACT_ALREADY_EXISTS",
        "An artifact destination already exists and no artifact was replaced.",
      );
    } catch (error) {
      if (error instanceof SecureArtifactWriterError) {
        throw error;
      }
      if (!hasErrorCode(error, "ENOENT")) {
        throw artifactWriteFailed();
      }
    }
  }
}

async function unlinkIfSameFile(path: string, handle: FileHandle): Promise<void> {
  const [published, temporary] = await Promise.all([lstat(path), handle.stat()]);
  if (published.dev === temporary.dev && published.ino === temporary.ino) {
    await unlink(path);
  }
}

async function syncDirectories(handles: ReadonlyMap<string, FileHandle>): Promise<void> {
  for (const handle of handles.values()) {
    await handle.sync();
  }
}

async function openPrivateDirectory(path: string): Promise<FileHandle> {
  let before;
  try {
    before = await lstat(path);
  } catch {
    throw insecureOutputDirectory();
  }
  if (!before.isDirectory() || before.isSymbolicLink() || !isPrivateOwner(before)) {
    throw insecureOutputDirectory();
  }

  let handle: FileHandle;
  try {
    handle = await open(
      path,
      constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW,
    );
  } catch {
    throw insecureOutputDirectory();
  }
  try {
    const after = await handle.stat();
    if (
      !after.isDirectory() ||
      before.dev !== after.dev ||
      before.ino !== after.ino ||
      !isPrivateOwner(after)
    ) {
      throw insecureOutputDirectory();
    }
    return handle;
  } catch (error) {
    await handle.close().catch(() => undefined);
    if (error instanceof SecureArtifactWriterError) {
      throw error;
    }
    throw insecureOutputDirectory();
  }
}

function isPrivateOwner(stats: Stats): boolean {
  const effectiveUserId = typeof process.geteuid === "function" ? process.geteuid() : undefined;
  return (
    (stats.mode & PRIVATE_DIRECTORY_FORBIDDEN_MODE) === 0 &&
    (effectiveUserId === undefined || stats.uid === effectiveUserId)
  );
}

async function createTemporaryFile(
  outputDirectory: string,
): Promise<{ path: string; handle: FileHandle }> {
  for (let attempt = 0; attempt < TEMPORARY_NAME_ATTEMPTS; attempt += 1) {
    const path = `${outputDirectory}${sep}.topomare-artifact-${randomBytes(16).toString("hex")}.tmp`;
    try {
      const handle = await open(
        path,
        constants.O_CREAT |
          constants.O_EXCL |
          constants.O_WRONLY |
          constants.O_NOFOLLOW,
        PRIVATE_FILE_MODE,
      );
      return { path, handle };
    } catch (error) {
      if (hasErrorCode(error, "EEXIST")) {
        continue;
      }
      throw error;
    }
  }
  throw new SecureArtifactWriterError(
    "ARTIFACT_WRITE_FAILED",
    "The private artifact could not be written securely.",
  );
}

function insecureOutputDirectory(): SecureArtifactWriterError {
  return new SecureArtifactWriterError(
    "INSECURE_OUTPUT_DIRECTORY",
    "The artifact output directory must be an existing owner-private directory.",
  );
}

function insecureInputArtifact(): SecureArtifactWriterError {
  return new SecureArtifactWriterError(
    "INSECURE_INPUT_ARTIFACT",
    "A private migration artifact could not be read securely.",
  );
}

function artifactWriteFailed(): SecureArtifactWriterError {
  return new SecureArtifactWriterError(
    "ARTIFACT_WRITE_FAILED",
    "The private artifact set could not be written securely.",
  );
}

function hasErrorCode(error: unknown, code: string): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as { code?: unknown }).code === code
  );
}
