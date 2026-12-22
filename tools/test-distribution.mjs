import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import net from "node:net";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const binary = process.platform === "win32"
  ? path.join(projectRoot, "artifacts", "sc006", "backend", "secretaria-backend-win-x64.exe")
  : path.join(projectRoot, "artifacts", "sc006", "backend", "secretaria-backend-linux-x64");

if (!fs.existsSync(binary)) throw new Error(`Backend empacotado não encontrado: ${binary}`);

function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = typeof address === "object" && address ? address.port : 0;
      server.close(() => resolve(port));
    });
  });
}

async function waitFor(url, child) {
  const deadline = Date.now() + 15000;
  let lastError = "";
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error(`backend encerrou durante o teste (${child.exitCode})`);
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(1000) });
      if (response.ok) return response;
      lastError = `HTTP ${response.status}`;
    } catch (error) {
      lastError = error instanceof Error ? error.message : String(error);
    }
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  throw new Error(`backend não respondeu em 15s: ${lastError}`);
}

const root = fs.mkdtempSync(path.join(os.tmpdir(), "secretaria-sc006-distribution-"));
const dataDir = path.join(root, "data");
const backup = path.join(root, "backup.sqlite3");
const port = await freePort();
const child = spawn(binary, [], {
  cwd: root,
  env: {
    ...process.env,
    SECRETARIA_DATA_DIR: dataDir,
    SECRETARIA_PANEL_HOST: "127.0.0.1",
    SECRETARIA_PANEL_PORT: String(port),
    SECRETARIA_ENABLE_WHATSAPP: "false",
    SECRETARIA_ENABLE_TELEGRAM: "false",
  },
  stdio: ["ignore", "pipe", "pipe"],
  windowsHide: true,
});
let output = "";
child.stdout.setEncoding("utf8");
child.stderr.setEncoding("utf8");
child.stdout.on("data", (chunk) => { output += chunk; });
child.stderr.on("data", (chunk) => { output += chunk; });

try {
  const response = await waitFor(`http://127.0.0.1:${port}/api/auth/status`, child);
  const status = await response.json();
  if (typeof status.setupRequired !== "boolean") throw new Error("status de autenticação incompatível");
  const page = await fetch(`http://127.0.0.1:${port}/`);
  const html = await page.text();
  if (!html.includes("Secretária Comercial")) throw new Error("painel estático não foi empacotado");
  child.kill();
  await new Promise((resolve) => child.once("exit", resolve));

  const backupRun = spawn(binary, ["--backup", backup], {
    cwd: root,
    env: { ...process.env, SECRETARIA_DATA_DIR: dataDir },
    stdio: "pipe",
    windowsHide: true,
  });
  let backupOutput = "";
  backupRun.stdout.setEncoding("utf8");
  backupRun.stderr.setEncoding("utf8");
  backupRun.stdout.on("data", (chunk) => { backupOutput += chunk; });
  backupRun.stderr.on("data", (chunk) => { backupOutput += chunk; });
  const [exitCode] = await new Promise((resolve) => backupRun.once("exit", (...args) => resolve(args)));
  if (exitCode !== 0 || !fs.existsSync(backup) || fs.statSync(backup).size === 0) {
    throw new Error(`backup empacotado falhou (${exitCode}): ${backupOutput}`);
  }
  console.log(JSON.stringify({ binary, panel: "ok", sqliteBackup: "ok", dataDir }, null, 2));
} finally {
  if (child.exitCode === null) {
    child.kill();
    await Promise.race([
      new Promise((resolve) => child.once("exit", resolve)),
      new Promise((resolve) => setTimeout(resolve, 1500)),
    ]);
  }
  try {
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 8, retryDelay: 250 });
  } catch (error) {
    // Windows can release the native SQLite handle a moment after exit. The
    // test result is already known; retain the temp path for manual cleanup
    // rather than hiding the packaging result behind a cleanup race.
    console.warn(`Limpeza temporária adiada: ${root}`);
    if (process.env.SECRETARIA_DISTRIBUTION_DEBUG === "1") console.warn(error);
  }
  if (output && process.env.SECRETARIA_DISTRIBUTION_DEBUG === "1") console.log(output);
}

