import "dotenv/config";
import { mkdirSync } from "fs";
import { SessionStore } from "./sessions/store.js";
import { Bot } from "./bot.js";

const token = process.env.DISCORD_TOKEN;
if (!token) {
  console.error("DISCORD_TOKEN is required. Set it in .env");
  process.exit(1);
}

const agentName = process.env.AGENT_NAME ?? "Agent";
const agentDescription = process.env.AGENT_DESCRIPTION || undefined;

const dataDir = process.env.DATA_DIR ?? "data";
mkdirSync(dataDir, { recursive: true });
const store = new SessionStore(`${dataDir}/office.db`);
const bot = new Bot({ token, store, agentName, agentDescription });

// Graceful shutdown
const shutdown = async () => {
  await bot.shutdown();
  store.close();
  process.exit(0);
};

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);

bot.start().catch((err) => {
  console.error("Failed to start bot:", err);
  store.close();
  process.exit(1);
});
