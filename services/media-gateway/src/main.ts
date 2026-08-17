import { loadMediaGatewayConfig } from "./config.js";
import { createMediaGatewayServer } from "./server.js";

const config = await loadMediaGatewayConfig();
const server = await createMediaGatewayServer({ config });

const shutdown = async (): Promise<void> => {
  await server.close();
};

process.on("SIGINT", () => void shutdown());
process.on("SIGTERM", () => void shutdown());

await server.listen({ host: config.httpHost, port: config.httpPort });
