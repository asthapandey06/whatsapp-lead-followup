import { loadEnv } from "./config/env.js";
import { buildContainer } from "./container.js";
import { log } from "./log/logger.js";

const env = loadEnv();
const container = await buildContainer(env);
const server = container.app.listen(env.PORT, () => {
  log("INFO", `Lead follow-up API listening on http://localhost:${env.PORT}`);
});

async function shutdown(signal: string) {
  log("INFO", `${signal} received, shutting down`);
  server.close();
  await container.close();
  process.exit(0);
}
process.on("SIGINT", () => void shutdown("SIGINT"));
process.on("SIGTERM", () => void shutdown("SIGTERM"));
