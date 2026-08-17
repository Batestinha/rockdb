import { loadMediaGatewayConfig } from "./config.js";
import { createMediaGatewayServer } from "./server.js";

const config = await loadMediaGatewayConfig();
const server = await createMediaGatewayServer({ config });

let shutdownPromise: Promise<void> | undefined;
const shutdown = (): Promise<void> => {
  shutdownPromise ??= server.close();
  return shutdownPromise;
};

process.once("SIGINT", () => void shutdown());
process.once("SIGTERM", () => void shutdown());

await server.listen({ host: config.httpHost, port: config.httpPort });
