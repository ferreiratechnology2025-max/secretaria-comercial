import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const artifactRoot = path.join(projectRoot, "artifacts", "sc006", "linux");
const staging = path.join(artifactRoot, "secretaria-comercial-linux-x64");
const backend = path.join(projectRoot, "artifacts", "sc006", "backend", "secretaria-backend-linux-x64");
const sourceDir = path.join(projectRoot, "distribution", "linux");

if (!fs.existsSync(backend)) throw new Error("Backend Linux não encontrado; execute npm run build:backend.");
fs.rmSync(staging, { recursive: true, force: true });
fs.mkdirSync(path.join(staging, "tools"), { recursive: true });
fs.copyFileSync(backend, path.join(staging, "secretaria-backend"));
fs.copyFileSync(path.join(projectRoot, "tools", "faster_whisper_worker.py"), path.join(staging, "tools", "faster_whisper_worker.py"));

const files = [
  "install.sh",
  "uninstall.sh",
  "backup.sh",
  "restore.sh",
  "update.sh",
  "update-release.sh",
  "secretaria-comercial-update.service",
  "secretaria-comercial-update.timer",
  "secretaria-comercial.service",
  "secretaria.env.example",
  "Caddyfile.example",
  "README.md",
];
for (const file of files) fs.copyFileSync(path.join(sourceDir, file), path.join(staging, file));

for (const file of ["secretaria-backend", "install.sh", "uninstall.sh", "backup.sh", "restore.sh", "update.sh", "update-release.sh"]) {
  fs.chmodSync(path.join(staging, file), 0o755);
}
fs.mkdirSync(artifactRoot, { recursive: true });
const archive = path.join(artifactRoot, "secretaria-comercial-linux-x64.tar.gz");
const tar = spawnSync("tar", ["-czf", archive, "-C", staging, "."], { cwd: projectRoot, stdio: "inherit" });
if (tar.error) throw tar.error;
if (tar.status !== 0) throw new Error(`tar falhou (${tar.status}).`);
console.log(`Pacote Linux: ${archive}`);

