import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const packageJson = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
const args = process.argv.slice(2);
const valueAfter = (name) => {
  const index = args.indexOf(name);
  return index === -1 ? undefined : args[index + 1];
};
const version = valueAfter("--version") ?? packageJson.version;
const output = path.resolve(root, valueAfter("--output") ?? "manifest.json");
const assets = {
  "windows-x64": valueAfter("--windows"),
  "linux-x64": valueAfter("--linux"),
};
if (!/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(version)) throw new Error("versão SemVer inválida");
if (version !== packageJson.version) throw new Error(`manifesto ${version} diverge do package.json ${packageJson.version}`);
for (const [platform, file] of Object.entries(assets)) {
  if (!file) throw new Error(`informe --${platform === "windows-x64" ? "windows" : "linux"}`);
  if (!fs.existsSync(file)) throw new Error(`artefato não encontrado: ${file}`);
}
const manifest = {
  schema: 1,
  repository: "ferreiratechnology2025-max/secretaria-comercial",
  version,
  tag: `v${version}`,
  channel: version.includes("-") ? "alpha" : "stable",
  publishedAt: new Date().toISOString(),
  assets: Object.fromEntries(Object.entries(assets).map(([platform, file]) => {
    const bytes = fs.readFileSync(file);
    return [platform, { name: path.basename(file), size: bytes.length, sha256: crypto.createHash("sha256").update(bytes).digest("hex") }];
  })),
};
fs.writeFileSync(output, `${JSON.stringify(manifest, null, 2)}\n`, { mode: 0o644 });
console.log(output);
