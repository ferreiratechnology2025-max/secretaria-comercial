import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

/**
 * Small local vault for installation secrets.
 * The SQLite database stores only presence/status; values are encrypted at rest
 * and are loaded into memory only while the provider/adapter is running.
 */
export class SecretStore {
  private readonly directory: string;
  private readonly masterKeyPath: string;
  private readonly masterKey: Buffer;

  public constructor(dataDir: string) {
    this.directory = path.join(path.resolve(dataDir), "secrets");
    this.masterKeyPath = path.join(this.directory, ".master.key");
    fs.mkdirSync(this.directory, { recursive: true, mode: 0o700 });
    this.masterKey = this.loadOrCreateMasterKey();
  }

  public get(name: string): string | undefined {
    const filePath = this.secretPath(name);
    if (!fs.existsSync(filePath)) return undefined;
    try {
      const [ivText, tagText, cipherText] = fs.readFileSync(filePath, "utf8").trim().split(".");
      if (!ivText || !tagText || !cipherText) return undefined;
      const decipher = crypto.createDecipheriv(
        "aes-256-gcm",
        this.masterKey,
        Buffer.from(ivText, "base64url"),
      );
      decipher.setAuthTag(Buffer.from(tagText, "base64url"));
      return Buffer.concat([
        decipher.update(Buffer.from(cipherText, "base64url")),
        decipher.final(),
      ]).toString("utf8");
    } catch {
      // Do not turn a damaged or mismatched vault into an apparently empty
      // credential. The caller must know that the installation needs its
      // original vault restored before a secret can be used again.
      throw new Error("secret_store_unreadable");
    }
  }

  public set(name: string, value: string): void {
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv("aes-256-gcm", this.masterKey, iv);
    const encrypted = Buffer.concat([cipher.update(value, "utf8"), cipher.final()]);
    const payload = [
      iv.toString("base64url"),
      cipher.getAuthTag().toString("base64url"),
      encrypted.toString("base64url"),
    ].join(".");
    const destination = this.secretPath(name);
    const temporary = `${destination}.${crypto.randomUUID()}.tmp`;
    fs.writeFileSync(temporary, payload, { encoding: "utf8", mode: 0o600 });
    this.restrict(temporary);
    fs.renameSync(temporary, destination);
    this.restrict(destination);
  }

  public delete(name: string): void {
    const filePath = this.secretPath(name);
    try { fs.unlinkSync(filePath); } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }

  public has(name: string): boolean {
    return Boolean(this.get(name));
  }

  private secretPath(name: string): string {
    if (!/^[a-z0-9_-]+$/i.test(name)) throw new Error("invalid_secret_name");
    return path.join(this.directory, `${name}.enc`);
  }

  private loadOrCreateMasterKey(): Buffer {
    if (fs.existsSync(this.masterKeyPath)) {
      const key = fs.readFileSync(this.masterKeyPath);
      if (key.length === 32) return key;
      throw new Error("invalid_secret_store_key");
    }
    const hasEncryptedSecrets = fs.readdirSync(this.directory).some((fileName) =>
      /^[a-z0-9_-]+\.enc$/i.test(fileName),
    );
    if (hasEncryptedSecrets) {
      throw new Error("secret_store_master_key_missing");
    }
    const key = crypto.randomBytes(32);
    const descriptor = fs.openSync(this.masterKeyPath, "wx", 0o600);
    try { fs.writeFileSync(descriptor, key); } finally { fs.closeSync(descriptor); }
    this.restrict(this.masterKeyPath);
    return key;
  }

  private restrict(filePath: string): void {
    try { fs.chmodSync(filePath, 0o600); } catch { /* Windows ACLs are inherited from the data directory. */ }
  }
}
