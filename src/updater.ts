import crypto from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

export const UPDATE_REPOSITORY = "ferreiratechnology2025-max/secretaria-comercial";
export const UPDATE_SCHEMA = 1;

export type UpdateChannel = "stable" | "alpha";
export type UpdateState = "idle" | "checking" | "up_to_date" | "available" | "ready" | "failed";

export interface ReleaseAssetManifest {
  name: string;
  sha256: string;
  size: number;
}

export interface ReleaseManifest {
  schema: 1;
  repository: string;
  version: string;
  tag: string;
  channel: UpdateChannel;
  publishedAt: string;
  assets: Record<string, ReleaseAssetManifest>;
}

export interface UpdateStatus {
  currentVersion: string;
  channel: UpdateChannel;
  automaticEnabled: boolean;
  state: UpdateState;
  availableVersion?: string;
  releaseUrl?: string;
  preparedPath?: string;
  lastCheckedAt?: string;
  lastError?: string;
}

interface GithubRelease {
  tag_name?: unknown;
  name?: unknown;
  html_url?: unknown;
  prerelease?: unknown;
  draft?: unknown;
  assets?: unknown;
}

interface GithubAsset {
  name?: unknown;
  browser_download_url?: unknown;
}

function parseVersion(value: string): { major: number; minor: number; patch: number; pre: string[] } {
  const match = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/.exec(value.trim());
  if (!match) throw new Error("version_invalid");
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    pre: match[4] ? match[4].split(".") : [],
  };
}

export function compareVersions(left: string, right: string): number {
  const a = parseVersion(left);
  const b = parseVersion(right);
  for (const key of ["major", "minor", "patch"] as const) {
    if (a[key] !== b[key]) return a[key] > b[key] ? 1 : -1;
  }
  if (!a.pre.length && !b.pre.length) return 0;
  if (!a.pre.length) return 1;
  if (!b.pre.length) return -1;
  const length = Math.max(a.pre.length, b.pre.length);
  for (let index = 0; index < length; index += 1) {
    if (a.pre[index] === undefined) return -1;
    if (b.pre[index] === undefined) return 1;
    if (a.pre[index] === b.pre[index]) continue;
    const aNumber = /^\d+$/.test(a.pre[index]);
    const bNumber = /^\d+$/.test(b.pre[index]);
    if (aNumber && bNumber) return Number(a.pre[index]) > Number(b.pre[index]) ? 1 : -1;
    if (aNumber !== bNumber) return aNumber ? -1 : 1;
    return a.pre[index] > b.pre[index] ? 1 : -1;
  }
  return 0;
}

function platformKey(): string {
  if (process.platform === "win32" && process.arch === "x64") return "windows-x64";
  if (process.platform === "linux" && process.arch === "x64") return "linux-x64";
  throw new Error("platform_not_supported");
}

function defaultChannel(version: string): UpdateChannel {
  return version.includes("-") ? "alpha" : "stable";
}

function asRelease(value: unknown): GithubRelease {
  if (!value || typeof value !== "object") throw new Error("github_release_invalid");
  return value as GithubRelease;
}

function asAssets(value: unknown): GithubAsset[] {
  if (!Array.isArray(value)) throw new Error("github_assets_invalid");
  return value.filter((item): item is GithubAsset => Boolean(item && typeof item === "object"));
}

function assetByName(release: GithubRelease, name: string): GithubAsset {
  const asset = asAssets(release.assets).find((item) => item.name === name);
  if (!asset || typeof asset.browser_download_url !== "string") throw new Error(`release_asset_missing:${name}`);
  return asset;
}

async function fetchWithTimeout(url: string, init: RequestInit = {}): Promise<Response> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 30_000);
  try {
    return await fetch(url, {
      ...init,
      signal: controller.signal,
      headers: {
        Accept: "application/vnd.github+json",
        "User-Agent": "secretaria-comercial-updater",
        ...(init.headers ?? {}),
      },
    });
  } finally {
    clearTimeout(timeout);
  }
}

async function fetchJson(url: string): Promise<unknown> {
  const response = await fetchWithTimeout(url);
  if (!response.ok) throw new Error(`update_http_${response.status}`);
  return response.json();
}

async function fetchText(url: string): Promise<string> {
  const response = await fetchWithTimeout(url, { headers: { Accept: "application/octet-stream" } });
  if (!response.ok) throw new Error(`update_http_${response.status}`);
  return response.text();
}

function manifestValue(value: unknown, repository: string, release: GithubRelease): ReleaseManifest {
  if (!value || typeof value !== "object") throw new Error("release_manifest_invalid");
  const manifest = value as Partial<ReleaseManifest>;
  if (manifest.schema !== UPDATE_SCHEMA || manifest.repository !== repository) throw new Error("release_manifest_untrusted");
  if (typeof manifest.version !== "string" || typeof manifest.tag !== "string" || typeof manifest.publishedAt !== "string") {
    throw new Error("release_manifest_invalid");
  }
  if (manifest.tag !== release.tag_name || manifest.version !== String(release.tag_name).replace(/^v/, "")) {
    throw new Error("release_manifest_mismatch");
  }
  if (manifest.channel !== "stable" && manifest.channel !== "alpha") throw new Error("release_channel_invalid");
  if (!manifest.assets || typeof manifest.assets !== "object") throw new Error("release_assets_invalid");
  const assets: Record<string, ReleaseAssetManifest> = {};
  for (const [key, item] of Object.entries(manifest.assets)) {
    if (!item || typeof item !== "object") throw new Error("release_asset_invalid");
    const asset = item as Partial<ReleaseAssetManifest>;
    const size = asset.size;
    if (typeof asset.name !== "string" || !/^[a-zA-Z0-9._-]+$/.test(asset.name) || !/^[a-f0-9]{64}$/.test(String(asset.sha256)) || typeof size !== "number" || !Number.isSafeInteger(size) || size < 1) {
      throw new Error("release_asset_invalid");
    }
    assets[key] = { name: asset.name, sha256: String(asset.sha256), size };
  }
  return {
    schema: UPDATE_SCHEMA,
    repository,
    version: manifest.version,
    tag: manifest.tag,
    channel: manifest.channel,
    publishedAt: manifest.publishedAt,
    assets,
  };
}

async function writeJsonAtomic(filePath: string, value: unknown): Promise<void> {
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  const temporary = `${filePath}.${process.pid}.tmp`;
  await fs.writeFile(temporary, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });
  await fs.rename(temporary, filePath);
}

export class UpdateManager {
  private readonly statusPath: string;
  private readonly settingsPath: string;
  private readonly repository: string;
  private readonly channel: UpdateChannel;
  private readonly currentVersion: string;
  private readonly platform: string;
  private readonly apiBaseUrl: string;
  private status: UpdateStatus;

  public constructor(options: { dataDir: string; currentVersion: string; repository?: string; channel?: UpdateChannel; apiBaseUrl?: string }) {
    this.currentVersion = options.currentVersion;
    this.repository = options.repository ?? process.env.SECRETARIA_UPDATE_REPOSITORY ?? UPDATE_REPOSITORY;
    this.channel = options.channel ?? (process.env.SECRETARIA_UPDATE_CHANNEL as UpdateChannel | undefined) ?? defaultChannel(options.currentVersion);
    if (this.channel !== "stable" && this.channel !== "alpha") throw new Error("update_channel_invalid");
    this.platform = platformKey();
    this.apiBaseUrl = options.apiBaseUrl ?? process.env.SECRETARIA_UPDATE_API ?? "https://api.github.com";
    this.statusPath = path.join(options.dataDir, "update-status.json");
    this.settingsPath = path.join(options.dataDir, "update-settings.json");
    this.status = {
      currentVersion: this.currentVersion,
      channel: this.channel,
      automaticEnabled: process.env.SECRETARIA_AUTO_UPDATE === "true",
      state: "idle",
    };
  }

  public async getStatus(): Promise<UpdateStatus> {
    try {
      const stored = JSON.parse(await fs.readFile(this.statusPath, "utf8")) as Partial<UpdateStatus>;
      this.status = { ...this.status, ...stored, currentVersion: this.currentVersion, channel: this.channel };
    } catch {
      // First run has no status file.
    }
    try {
      const settings = JSON.parse(await fs.readFile(this.settingsPath, "utf8")) as Partial<{ automaticEnabled: boolean }>;
      if (typeof settings.automaticEnabled === "boolean") this.status.automaticEnabled = settings.automaticEnabled;
    } catch {
      // The environment default remains active until the administrator changes it.
    }
    return { ...this.status };
  }

  public async setAutomaticEnabled(enabled: boolean): Promise<UpdateStatus> {
    await writeJsonAtomic(this.settingsPath, { automaticEnabled: enabled, updatedAt: new Date().toISOString() });
    this.status = { ...(await this.getStatus()), automaticEnabled: enabled };
    await writeJsonAtomic(this.statusPath, this.status);
    return { ...this.status };
  }

  public async check(): Promise<UpdateStatus> {
    this.status = { ...(await this.getStatus()), state: "checking", lastError: undefined };
    await writeJsonAtomic(this.statusPath, this.status);
    try {
      const releasesUrl = `${this.apiBaseUrl}/repos/${this.repository}/releases?per_page=20`;
      const releases = await fetchJson(releasesUrl);
      if (!Array.isArray(releases)) throw new Error("github_releases_invalid");
      const candidate = releases
        .map(asRelease)
        .filter((release) => release.draft !== true && release.prerelease === (this.channel === "alpha"))
        .filter((release) => typeof release.tag_name === "string")
        .sort((left, right) => compareVersions(String(right.tag_name).replace(/^v/, ""), String(left.tag_name).replace(/^v/, "")))
        .find((release) => compareVersions(String(release.tag_name).replace(/^v/, ""), this.currentVersion) > 0);
      const lastCheckedAt = new Date().toISOString();
      if (!candidate) {
        this.status = { ...(await this.getStatus()), state: "up_to_date", lastCheckedAt, lastError: undefined };
        await writeJsonAtomic(this.statusPath, this.status);
        return { ...this.status };
      }
      const manifestAsset = assetByName(candidate, "manifest.json");
      const manifest = manifestValue(JSON.parse(await fetchText(String(manifestAsset.browser_download_url))), this.repository, candidate);
      const releaseVersion = manifest.version;
      if (compareVersions(releaseVersion, this.currentVersion) <= 0 || manifest.channel !== this.channel) {
        this.status = { ...(await this.getStatus()), state: "up_to_date", lastCheckedAt, lastError: undefined };
      } else if (!manifest.assets[this.platform]) {
        throw new Error(`release_platform_missing:${this.platform}`);
      } else {
        this.status = {
          ...(await this.getStatus()),
          state: "available",
          availableVersion: releaseVersion,
          releaseUrl: typeof candidate.html_url === "string" ? candidate.html_url : undefined,
          lastCheckedAt,
          lastError: undefined,
        };
      }
      await writeJsonAtomic(this.statusPath, this.status);
      return { ...this.status };
    } catch (error) {
      this.status = { ...(await this.getStatus()), state: "failed", lastCheckedAt: new Date().toISOString(), lastError: error instanceof Error ? error.message : "update_check_failed" };
      await writeJsonAtomic(this.statusPath, this.status);
      return { ...this.status };
    }
  }

  public async prepareUpdate(destinationDir: string): Promise<{ status: UpdateStatus; packagePath?: string }> {
    const status = await this.check();
    if (status.state !== "available" || !status.availableVersion) return { status };
    const releases = await fetchJson(`${this.apiBaseUrl}/repos/${this.repository}/releases?per_page=20`);
    if (!Array.isArray(releases)) throw new Error("github_releases_invalid");
    const release = releases.map(asRelease).find((item) => String(item.tag_name).replace(/^v/, "") === status.availableVersion);
    if (!release) throw new Error("release_disappeared");
    const manifest = manifestValue(JSON.parse(await fetchText(String(assetByName(release, "manifest.json").browser_download_url))), this.repository, release);
    const asset = manifest.assets[this.platform];
    const packageAsset = assetByName(release, asset.name);
    await fs.mkdir(destinationDir, { recursive: true });
    const temporaryPath = path.join(destinationDir, `${asset.name}.${process.pid}.download`);
    const finalPath = path.join(destinationDir, asset.name);
    const response = await fetchWithTimeout(String(packageAsset.browser_download_url), { headers: { Accept: "application/octet-stream" } });
    if (!response.ok) throw new Error(`update_http_${response.status}`);
    const bytes = Buffer.from(await response.arrayBuffer());
    if (bytes.length !== asset.size || crypto.createHash("sha256").update(bytes).digest("hex") !== asset.sha256) {
      throw new Error("update_checksum_mismatch");
    }
    await fs.writeFile(temporaryPath, bytes, { mode: process.platform === "win32" ? 0o600 : 0o700 });
    await fs.rename(temporaryPath, finalPath);
    this.status = { ...(await this.getStatus()), state: "ready", preparedPath: finalPath, lastError: undefined };
    await writeJsonAtomic(this.statusPath, this.status);
    return { status: { ...this.status }, packagePath: finalPath };
  }

  public async isAutomaticEnabled(): Promise<boolean> {
    return (await this.getStatus()).automaticEnabled;
  }

  public static temporaryDirectory(prefix = "secretaria-update-"): Promise<string> {
    return fs.mkdtemp(path.join(os.tmpdir(), prefix));
  }
}
