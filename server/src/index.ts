import path from "node:path";
import { clientDirFromHere, createServer } from "./http";

const port = Number(process.env.PORT || 4721);
if (!Number.isInteger(port) || port < 1 || port > 65535) {
  console.error("PORT must be a number from 1 to 65535.");
  process.exit(1);
}

const dataDir = path.resolve(process.env.DATA_DIR || path.join(process.cwd(), "data"));
if (!(process.env.APP_PASSCODE ?? "").trim()) {
  console.warn("APP_PASSCODE is not set. The bot is open to anyone who can reach this port.");
}
const server = createServer({ dataDir, port, clientDir: clientDirFromHere() });
console.log(`Personal Agent Bot is listening on http://127.0.0.1:${server.port}`);
