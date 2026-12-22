import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const outputRoot = path.join(projectRoot, "artifacts", "sc006", "backend");
const tauriBinaryRoot = path.join(projectRoot, "src-tauri", "binaries");
const pkgEntry = path.join(projectRoot, "node_modules", "@yao-pkg", "pkg", "lib-es5", "bin.js");

if (!fs.existsSync(path.join(projectRoot, "dist", "src", "index.js"))) {
  throw new Error("dist/src/index.js não existe; execute npm run build antes do empacotamento.");
}

fs.mkdirSync(outputRoot, { recursive: true });
fs.mkdirSync(tauriBinaryRoot, { recursive: true });

const targets = [
  {
    target: "node24-win-x64",
    output: path.join(outputRoot, "secretaria-backend-win-x64.exe"),
    tauriName: "secretaria-backend-x86_64-pc-windows-msvc.exe",
  },
  {
    target: "node24-linux-x64",
    output: path.join(outputRoot, "secretaria-backend-linux-x64"),
    tauriName: "secretaria-backend-x86_64-unknown-linux-gnu",
  },
];

for (const item of targets) {
  const result = spawnSync(
    process.execPath,
    [
      pkgEntry,
      "--config",
      path.join(projectRoot, "package.json"),
      "--targets",
      item.target,
      "--output",
      item.output,
      path.join(projectRoot, "dist", "src", "index.js"),
    ],
    { cwd: projectRoot, stdio: "inherit", windowsHide: true },
  );
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`pkg falhou para ${item.target} (${result.status}).`);
  fs.copyFileSync(item.output, path.join(tauriBinaryRoot, item.tauriName));
  console.log(`Backend ${item.target}: ${item.output}`);
}

