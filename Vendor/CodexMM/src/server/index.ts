import os from "node:os";
import path from "node:path";

import { resolveClientDistPath } from "./runtime-paths";
import { startServer } from "./server";

const port = Number(process.env.PORT ?? 4318);
const homeDirectory = os.homedir();
const codexHome = process.env.CODEX_HOME ?? path.join(homeDirectory, ".codex");
const managerHome =
  process.env.CODEX_MANAGER_HOME ??
  path.join(homeDirectory, ".codex-session-manager");
const clientDistPath = resolveClientDistPath();

if (!process.env.NODE_ENV) {
  process.env.NODE_ENV = "production";
}

void startServer({
  port,
  codexHome,
  managerHome,
  clientDistPath,
}).then(() => {
  console.log(`Codex Session Manager listening on http://127.0.0.1:${port}`);
});
