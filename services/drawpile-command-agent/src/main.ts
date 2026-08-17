import { ProtectedBackgroundReader } from "./background.js";
import { loadDrawpileCommandAgentConfig } from "./config.js";
import { SubprocessNativeRunner } from "./native-runner.js";
import { DrawpileCommandProcessor } from "./processor.js";
import { createDrawpileCommandAgentServer } from "./server.js";
import { DurableCommandStore } from "./store.js";

process.umask(0o077);

async function main(): Promise<void> {
  const config = await loadDrawpileCommandAgentConfig();
  const store = await DurableCommandStore.open(config.stateRoot);
  const backgroundReader = new ProtectedBackgroundReader({
    protectedMediaOrigin: config.protectedMediaOrigin,
    maximumInputBytes: config.maximumBackgroundBytes,
    maximumPixels: config.maximumPixels,
    minimumAuthorizationLifetimeMs: config.minimumAuthorizationLifetimeMs,
    fetchTimeoutMs: config.mediaTimeoutMs,
    expectedPixelDecoderSha256: config.expectedPixelDecoderSha256,
  });
  const runner = new SubprocessNativeRunner({
    executablePath: config.nativeExecutable,
    accountPassword: config.accountPassword,
    operatorRootSecret: config.operatorRootSecret,
    serverCertificate: config.serverCertificate,
    timeoutMs: config.nativeTimeoutMs,
    readinessTimeoutMs: config.readinessTimeoutMs,
  });
  const processor = new DrawpileCommandProcessor(
    store,
    backgroundReader,
    runner,
    config.maximumConcurrentCommands,
  );
  const server = createDrawpileCommandAgentServer({
    config,
    processor,
    readinessProbe: () => runner.probeServerCapability(),
  });
  let closePromise: Promise<void> | undefined;
  const close = async (): Promise<void> => {
    closePromise ??= (async () => {
      try {
        await server.close().catch(() => undefined);
        await processor.drain();
        store.close();
      } finally {
        config.accountPassword.fill(0);
        config.operatorRootSecret.fill(0);
        config.tlsKey.fill(0);
        config.tlsCertificate.fill(0);
        config.serverCertificate.fill(0);
      }
    })();
    return closePromise;
  };
  const closeForSignal = (): void => {
    void close().then(
      () => process.exit(0),
      () => process.exit(1),
    );
  };
  process.once("SIGTERM", closeForSignal);
  process.once("SIGINT", closeForSignal);
  try {
    await server.listen({ host: config.httpsHost, port: config.httpsPort });
    process.stdout.write("topomare-drawpile-command-agent listening\n");
  } catch (error) {
    await close();
    throw error;
  }
}

main().catch(() => {
  process.stderr.write("topomare-drawpile-command-agent failed to start\n");
  process.exitCode = 1;
});
