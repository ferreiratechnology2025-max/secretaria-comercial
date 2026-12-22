import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const files = execFileSync("git", ["ls-files", "-co", "--exclude-standard"], { cwd: root, encoding: "utf8" })
  .split(/\r?\n/).map((item) => item.trim()).filter(Boolean);
const forbidden = files.filter((file) => /(^|\/)(data|artifacts|node_modules|dist|src-tauri\/(target|gen|binaries))\//.test(file) || /(?:\.sqlite3?|\.log|\.pyc)$/.test(file));
if (forbidden.length) throw new Error(`arquivos privados ou gerados no conjunto público:\n${forbidden.join("\n")}`);
for (const required of ["LICENSE", "README.md", "docs/SPEC.md", "docs/PUBLICACAO.md", "package-lock.json"]) {
  if (!files.includes(required)) throw new Error(`arquivo público obrigatório ausente: ${required}`);
}
const packageJson = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
const direct = [
  ["@whiskeysockets/baileys", "6.7.24", "MIT"],
  ["better-sqlite3", "13.0.3", "MIT"],
  ["fflate", "0.8.3", "MIT"],
  ["pdf-parse", "1.1.1", "MIT"],
  ["qrcode", "1.5.4", "MIT"],
];
for (const [name, version, license] of direct) {
  const packagePath = path.join(root, "node_modules", name, "package.json");
  const metadata = JSON.parse(fs.readFileSync(packagePath, "utf8"));
  if (metadata.version !== version || metadata.license !== license) throw new Error(`licença/versão inesperada: ${name}`);
}
console.log(JSON.stringify({ ok: true, files: files.length, packageVersion: packageJson.version, directLicenses: direct.length }, null, 2));
