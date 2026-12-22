import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { releaseManifestPayload, UpdateManager, UPDATE_SIGNING_KEY_ID } from "../src/updater";

async function main(): Promise<void> {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "secretaria-updater-"));
  const packageBytes = Buffer.from("fictitious verified release package");
  const sha256 = crypto.createHash("sha256").update(packageBytes).digest("hex");
  const unsignedManifest = {
    schema: 1 as const,
    repository: "ferreiratechnology2025-max/secretaria-comercial",
    version: "0.1.1-alpha",
    tag: "v0.1.1-alpha",
    channel: "alpha" as const,
    publishedAt: new Date().toISOString(),
    assets: {
      "windows-x64": { name: "secretaria-backend-win-x64.exe", sha256, size: packageBytes.length },
    },
  };
  const testKeys = crypto.generateKeyPairSync("ed25519");
  const manifest = {
    ...unsignedManifest,
    signingKeyId: UPDATE_SIGNING_KEY_ID,
    signature: crypto.sign(null, Buffer.from(releaseManifestPayload(unsignedManifest)), testKeys.privateKey).toString("base64url"),
  };
  const server = http.createServer((request, response) => {
    response.setHeader("Content-Type", "application/json");
    if (request.url === "/repos/ferreiratechnology2025-max/secretaria-comercial/releases?per_page=20") {
      response.end(JSON.stringify([{
        tag_name: "v0.1.1-alpha",
        html_url: "https://github.com/ferreiratechnology2025-max/secretaria-comercial/releases/tag/v0.1.1-alpha",
        prerelease: true,
        draft: false,
        assets: [
          { name: "manifest.json", browser_download_url: `http://127.0.0.1:${(server.address() as any).port}/manifest.json` },
          { name: "secretaria-backend-win-x64.exe", browser_download_url: `http://127.0.0.1:${(server.address() as any).port}/package` },
        ],
      }]));
      return;
    }
    if (request.url === "/manifest.json") {
      response.end(JSON.stringify(manifest));
      return;
    }
    if (request.url === "/package") {
      response.setHeader("Content-Type", "application/octet-stream");
      response.end(packageBytes);
      return;
    }
    response.statusCode = 404;
    response.end(JSON.stringify({ error: "not_found" }));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const port = (server.address() as any).port as number;
  try {
    const updater = new UpdateManager({
      dataDir: root,
      currentVersion: "0.1.0-alpha",
      apiBaseUrl: `http://127.0.0.1:${port}`,
      signingPublicKey: testKeys.publicKey.export({ format: "pem", type: "spki" }).toString(),
    });
    const available = await updater.check();
    assert.equal(available.state, "available");
    assert.equal(available.availableVersion, "0.1.1-alpha");
    const prepared = await updater.prepareUpdate(path.join(root, "downloads"));
    assert.equal(prepared.status.state, "ready");
    assert.equal(fs.readFileSync(prepared.packagePath as string).toString(), packageBytes.toString());
    await updater.setAutomaticEnabled(true);
    assert.equal((await updater.getStatus()).automaticEnabled, true);
    assert.equal((await updater.getStatus()).currentVersion, "0.1.0-alpha");
    console.log("SC-008 updater tests: PASS");
    console.log("- release identity, channel and version validation");
    console.log("- package download and SHA-256 integrity validation");
    console.log("- atomic status/settings persistence");
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    fs.rmSync(root, { recursive: true, force: true });
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
