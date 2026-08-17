import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import type { Readable, Writable } from "node:stream";
import {
  DrawpileCommandAgentRejectionSchema,
  DrawpileDocumentProvisionAgentResponseSchema,
  DrawpileRouteLayerAgentResponseSchema,
  type DrawpileDocumentProvisionAgentRequest,
  type DrawpileDocumentProvisionAgentResponse,
  type DrawpileRouteLayerAgentRequest,
  type DrawpileRouteLayerAgentResponse,
} from "@topomare/contracts";
import type { DecodedCanonicalImage } from "@topomare/pixel-decoder";
import { z } from "zod";
import {
  NativeProbeResultSchema,
  NativeProvisionResultSchema,
  NativeRouteLayerResultSchema,
  REQUIRED_DRAWPILE_SERVER_CAPABILITY,
  buildNativeProbeEnvelope,
  buildNativeProvisionEnvelope,
  buildNativeRouteLayerEnvelope,
  type ProvisionEvidence,
} from "./native-contract.js";

const MAXIMUM_NATIVE_JSON_BYTES = 65_536;

export interface DrawpileNativeRunner {
  provision(
    request: DrawpileDocumentProvisionAgentRequest,
    background: DecodedCanonicalImage,
  ): Promise<DrawpileDocumentProvisionAgentResponse | z.infer<typeof DrawpileCommandAgentRejectionSchema>>;
  createRouteLayer(
    request: DrawpileRouteLayerAgentRequest,
    provisionEvidence: ProvisionEvidence,
  ): Promise<DrawpileRouteLayerAgentResponse | z.infer<typeof DrawpileCommandAgentRejectionSchema>>;
}

export class NativeRunnerUnavailableError extends Error {
  constructor() {
    super("native Drawpile companion is unavailable");
  }
}

export interface SubprocessNativeRunnerOptions {
  executablePath: string;
  accountPassword: Buffer;
  operatorRootSecret: Buffer;
  serverCertificate: Buffer;
  timeoutMs: number;
  readinessTimeoutMs: number;
}

export class SubprocessNativeRunner implements DrawpileNativeRunner {
  constructor(private readonly options: SubprocessNativeRunnerOptions) {}

  async probeServerCapability(): Promise<
    typeof REQUIRED_DRAWPILE_SERVER_CAPABILITY
  > {
    const result = NativeProbeResultSchema.parse(
      await this.#execute("probe", buildNativeProbeEnvelope()),
    );
    return result.serverCapability;
  }

  async provision(
    request: DrawpileDocumentProvisionAgentRequest,
    background: DecodedCanonicalImage,
  ): Promise<DrawpileDocumentProvisionAgentResponse | z.infer<typeof DrawpileCommandAgentRejectionSchema>> {
    const envelope = buildNativeProvisionEnvelope(request, background);
    const evidence = NativeProvisionResultSchema.parse(
      await this.#execute("provision", envelope, background.pixels),
    );
    if (evidence.status === "rejected") {
      return DrawpileCommandAgentRejectionSchema.parse({
        schemaVersion: 1,
        status: "rejected",
        commandTopic: request.commandTopic,
        idempotencyKey: request.idempotencyKey,
        payloadSha256: request.payloadSha256,
        code: evidence.code,
      });
    }
    return DrawpileDocumentProvisionAgentResponseSchema.parse({
      schemaVersion: 1,
      status: "succeeded",
      commandTopic: request.commandTopic,
      idempotencyKey: request.idempotencyKey,
      payloadSha256: request.payloadSha256,
      drawingDocumentId: request.drawingDocumentId,
      sessionAlias: request.bootstrapContract.sessionAlias,
      drawpileSessionUlid: evidence.drawpileSessionUlid,
      photoLayerId: evidence.photoLayerId,
      bootstrapContractSha256: request.bootstrapContractSha256,
      backgroundBlobSha256: request.bootstrapContract.backgroundBlobSha256,
      backgroundPixelSha256: request.bootstrapContract.backgroundPixelSha256,
      adminDescriptionSha256: request.bootstrapContract.adminDescriptionSha256,
      resetThreshold: 0,
      verification: {
        serverRelease: "2.3.0",
        protocolVersion: "25.1",
        sessionHosted: true,
        photoLayerName: "PHOTO",
        photoLayerBottom: true,
        photoLayerLocked: true,
        photoLayerWritePolicy: "OPERATOR_ONLY",
        routeLayerPolicy: "AUTHENTICATED_ROUTE_BRUSH_ONLY",
        automaticHistoryReset: false,
      },
    });
  }

  async createRouteLayer(
    request: DrawpileRouteLayerAgentRequest,
    provisionEvidence: ProvisionEvidence,
  ): Promise<DrawpileRouteLayerAgentResponse | z.infer<typeof DrawpileCommandAgentRejectionSchema>> {
    const envelope = buildNativeRouteLayerEnvelope(request, provisionEvidence);
    const evidence = NativeRouteLayerResultSchema.parse(
      await this.#execute("route-layer", envelope),
    );
    if (evidence.status === "rejected") {
      return DrawpileCommandAgentRejectionSchema.parse({
        schemaVersion: 1,
        status: "rejected",
        commandTopic: request.commandTopic,
        idempotencyKey: request.idempotencyKey,
        payloadSha256: request.payloadSha256,
        code: evidence.code,
      });
    }
    return DrawpileRouteLayerAgentResponseSchema.parse({
      schemaVersion: 1,
      status: "succeeded",
      commandTopic: request.commandTopic,
      idempotencyKey: request.idempotencyKey,
      payloadSha256: request.payloadSha256,
      drawingDocumentId: request.drawingDocumentId,
      drawpileSessionUlid: request.drawpileSessionUlid,
      lineId: request.lineId,
      semanticLayerId: request.semanticLayerId,
      stableCode: request.stableCode,
      layerName: request.layerName,
      drawpileLayerId: evidence.drawpileLayerId,
      verification: {
        serverRelease: "2.3.0",
        protocolVersion: "25.1",
        layerIdUnique: true,
        photoLayerUnchanged: true,
        brushPolicy: "AUTHENTICATED_ROUTE_BRUSH_ONLY",
        structuralWritesOperatorOnly: true,
        automaticHistoryReset: false,
      },
    });
  }

  async #execute(
    operation: "probe" | "provision" | "route-layer",
    envelope: unknown,
    pixels?: Buffer,
  ): Promise<unknown> {
    const runtimeRoot = await mkdtemp("/tmp/topomare-command-agent-");
    const commandOperation = operation !== "probe";
    const accountPassword = commandOperation
      ? Buffer.from(this.options.accountPassword)
      : undefined;
    const operatorRootSecret = commandOperation
      ? Buffer.from(this.options.operatorRootSecret)
      : undefined;
    const certificate = Buffer.from(this.options.serverCertificate);
    const child = spawn(this.options.executablePath, [operation], {
      shell: false,
      detached: true,
      windowsHide: true,
      stdio: [
        "ignore",
        "pipe",
        "pipe",
        "pipe",
        commandOperation ? "pipe" : "ignore",
        commandOperation ? "pipe" : "ignore",
        pixels ? "pipe" : "ignore",
        "pipe",
      ],
      env: {
        PATH: "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin",
        LANG: "C.UTF-8",
        LC_ALL: "C.UTF-8",
        QT_QPA_PLATFORM: "offscreen",
        HOME: runtimeRoot,
        XDG_CONFIG_HOME: `${runtimeRoot}/config`,
        XDG_CACHE_HOME: `${runtimeRoot}/cache`,
      },
    });
    const childStdio = child.stdio as unknown as Array<Readable | Writable | null | undefined>;
    const output = Promise.all([
      collectBounded(child.stdout, MAXIMUM_NATIVE_JSON_BYTES),
      drainBounded(child.stderr, MAXIMUM_NATIVE_JSON_BYTES),
    ]);
    void output.catch(() => undefined);
    const exit = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>(
      (resolve, reject) => {
        child.once("error", reject);
        child.once("exit", (code, signal) => resolve({ code, signal }));
      },
    );
    void exit.catch(() => undefined);
    const protocol = (async (): Promise<unknown> => {
      await Promise.all([
        writeChildFd(childStdio[3] as Writable | null, Buffer.from(JSON.stringify(envelope), "utf8")),
        accountPassword
          ? writeChildFd(childStdio[4] as Writable | null, accountPassword)
          : Promise.resolve(),
        operatorRootSecret
          ? writeChildFd(childStdio[5] as Writable | null, operatorRootSecret)
          : Promise.resolve(),
        pixels
          ? writeChildFd(childStdio[6] as Writable | null, pixels)
          : Promise.resolve(),
        writeChildFd(childStdio[7] as Writable | null, certificate),
      ]);
      const [exitResult, [stdoutBytes]] = await Promise.all([exit, output]);
      terminateProcessTree(child.pid);
      try {
        if (exitResult.code !== 0 || exitResult.signal !== null || stdoutBytes.length === 0) {
          throw new NativeRunnerUnavailableError();
        }
        let decoded: string;
        try {
          decoded = new TextDecoder("utf-8", { fatal: true }).decode(stdoutBytes);
        } catch {
          throw new NativeRunnerUnavailableError();
        }
        if (/\0/u.test(decoded)) throw new NativeRunnerUnavailableError();
        try {
          return JSON.parse(decoded);
        } catch {
          throw new NativeRunnerUnavailableError();
        }
      } finally {
        stdoutBytes.fill(0);
      }
    })();
    void protocol.catch(() => undefined);
    let timer: NodeJS.Timeout | undefined;
    const deadline = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => {
        terminateProcessTree(child.pid);
        destroyChildStreams(childStdio);
        reject(new NativeRunnerUnavailableError());
      }, operation === "probe" ? this.options.readinessTimeoutMs : this.options.timeoutMs);
    });
    try {
      return await Promise.race([protocol, deadline]);
    } catch (error) {
      terminateProcessTree(child.pid);
      destroyChildStreams(childStdio);
      if (error instanceof NativeRunnerUnavailableError) throw error;
      throw new NativeRunnerUnavailableError();
    } finally {
      if (timer) clearTimeout(timer);
      accountPassword?.fill(0);
      operatorRootSecret?.fill(0);
      certificate.fill(0);
      await rm(runtimeRoot, { recursive: true }).catch(() => undefined);
    }
  }
}

function terminateProcessTree(pid: number | undefined): void {
  if (pid === undefined) return;
  try {
    process.kill(-pid, "SIGKILL");
  } catch {
    // The process group may already have exited.
  }
}

function destroyChildStreams(
  streams: Array<Readable | Writable | null | undefined>,
): void {
  for (const stream of streams) stream?.destroy();
}

function collectBounded(stream: Readable | null, maximumBytes: number): Promise<Buffer> {
  if (!stream) return Promise.reject(new NativeRunnerUnavailableError());
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    let settled = false;
    const fail = (error: unknown): void => {
      if (settled) return;
      settled = true;
      for (const chunk of chunks) chunk.fill(0);
      reject(error);
    };
    stream.on("data", (chunk: Buffer) => {
      if (settled) return;
      total += chunk.length;
      if (total > maximumBytes) {
        stream.destroy();
        fail(new NativeRunnerUnavailableError());
        return;
      }
      chunks.push(Buffer.from(chunk));
    });
    stream.once("error", fail);
    stream.once("end", () => {
      if (settled) return;
      settled = true;
      const result = Buffer.concat(chunks, total);
      for (const chunk of chunks) chunk.fill(0);
      resolve(result);
    });
  });
}

function drainBounded(stream: Readable | null, maximumBytes: number): Promise<void> {
  if (!stream) return Promise.reject(new NativeRunnerUnavailableError());
  return new Promise((resolve, reject) => {
    let total = 0;
    let settled = false;
    const fail = (error: unknown): void => {
      if (settled) return;
      settled = true;
      reject(error);
    };
    stream.on("data", (chunk: Buffer) => {
      if (settled) return;
      total += chunk.length;
      if (total > maximumBytes) {
        stream.destroy();
        fail(new NativeRunnerUnavailableError());
      }
    });
    stream.once("error", fail);
    stream.once("end", () => {
      if (settled) return;
      settled = true;
      resolve();
    });
  });
}

function writeChildFd(stream: Writable | null, bytes: Buffer): Promise<void> {
  if (!stream) return Promise.reject(new NativeRunnerUnavailableError());
  return new Promise((resolve, reject) => {
    stream.once("error", reject);
    stream.end(bytes, (error?: Error | null) => (error ? reject(error) : resolve()));
  });
}
