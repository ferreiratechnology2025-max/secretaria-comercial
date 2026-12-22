import crypto from "node:crypto";
import fs from "node:fs";

const [manifestPath, privateKeyPath] = process.argv.slice(2);
if (!manifestPath || !privateKeyPath) throw new Error("uso: node tools/sign-release-manifest.mjs <manifest.json> <private-key.pem>");
const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
const { signingKeyId: _oldKeyId, signature: _oldSignature, ...unsigned } = manifest;
const canonicalize = (value) => {
  if (Array.isArray(value)) return `[${value.map(canonicalize).join(",")}]`;
  if (value && typeof value === "object") return `{${Object.entries(value).sort(([a], [b]) => a.localeCompare(b)).map(([key, item]) => `${JSON.stringify(key)}:${canonicalize(item)}`).join(",")}}`;
  return JSON.stringify(value);
};
manifest.signingKeyId = "ferreira-ed25519-2026-01";
manifest.signature = crypto.sign(null, Buffer.from(canonicalize(unsigned)), crypto.createPrivateKey(fs.readFileSync(privateKeyPath))).toString("base64url");
fs.writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
console.log(manifestPath);
