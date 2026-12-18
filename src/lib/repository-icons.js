const path = require("node:path");

function createFallbackIcon(nativeImage, provider = "") {
  if (["gitlab", "github"].includes(provider)) {
    const image = nativeImage.createFromPath(path.join(__dirname, "..", "assets", `${provider}.png`))
      .resize({ width: 18, height: 18 });
    if (provider === "github" && process.platform === "darwin") image.setTemplateImage(true);
    return image;
  }
  const size = 32;
  const pixels = Buffer.alloc(size * size * 4);
  for (let y = 2; y < 30; y += 1) {
    for (let x = 4; x < 28; x += 1) {
      const line = (x >= 9 && x <= 10) || (x >= 15 && x <= 23 && [9, 10, 15, 16, 21, 22].includes(y));
      const i = (y * size + x) * 4;
      pixels[i] = line ? 255 : 143;
      pixels[i + 1] = line ? 255 : 99;
      pixels[i + 2] = line ? 255 : 66;
      pixels[i + 3] = 255;
    }
  }
  return nativeImage.createFromBitmap(pixels, { width: size, height: size }).resize({ width: 18, height: 18 });
}

const MAX_IMAGE_BYTES = 1024 * 1024;

function imageType(bytes) {
  if (bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) return "image/png";
  if (bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255) return "image/jpeg";
  if (/^GIF8[79]a/.test(bytes.subarray(0, 6).toString("ascii"))) return "image/gif";
  if (bytes.subarray(0, 4).toString("ascii") === "RIFF" && bytes.subarray(8, 12).toString("ascii") === "WEBP") return "image/webp";
  return "";
}

async function fetchRepositoryIcon(url, connection, token, options = {}) {
  let target;
  try {
    target = new URL(url, connection.apiBaseUrl);
  } catch {
    return "";
  }
  const apiOrigin = new URL(connection.apiBaseUrl).origin;
  if (target.origin !== apiOrigin || !["http:", "https:"].includes(target.protocol) || target.username || target.password) return "";
  let mayAuthenticate = true;
  const signal = AbortSignal.timeout(10000);
  try {
    for (let hop = 0; hop <= 4; hop += 1) {
      const headers = { Accept: options.accept || "image/*, application/octet-stream" };
      if (mayAuthenticate && token) {
        if (connection.provider === "github") headers.Authorization = `Bearer ${token}`;
        else headers["PRIVATE-TOKEN"] = token;
      }
      const response = await fetch(target.href, { headers, redirect: "manual", signal });
      if ([301, 302, 303, 307, 308].includes(response.status)) {
        const location = response.headers.get("location");
        await response.body?.cancel();
        if (!location) return "";
        const next = new URL(location, target);
        // GitLab's avatar API returns a signed S3/CDN URL. Follow it anonymously,
        // never forwarding API credentials (even if it later redirects back).
        if (next.username || next.password || (next.origin !== apiOrigin && next.protocol !== "https:")
          || (target.protocol === "https:" && next.protocol !== "https:")) return "";
        mayAuthenticate = mayAuthenticate && next.origin === apiOrigin;
        target = next;
        continue;
      }
      if (!response.ok || Number(response.headers.get("content-length")) > MAX_IMAGE_BYTES) {
        await response.body?.cancel();
        return "";
      }
      const chunks = [];
      let size = 0;
      for await (const chunk of response.body) {
        size += chunk.length;
        if (size > MAX_IMAGE_BYTES) return "";
        chunks.push(chunk);
      }
      const bytes = Buffer.concat(chunks);
      // Signed upload URLs and repository raw APIs often use octet-stream.
      // Validate image signatures rather than trusting Content-Type.
      const type = imageType(bytes);
      return type ? `data:${type};base64,${bytes.toString("base64")}` : "";
    }
  } catch {
    // Missing, expired, unsupported or inaccessible images use the next fallback.
  }
  return "";
}

async function resolveRepositoryIcon({ connection, projectId, avatarUrl = "", defaultBranch = "", token, provider, decodeImage = async (data) => data }) {
  const decode = async (url, options) => {
    try {
      const data = await fetchRepositoryIcon(url, connection, token, options);
      return data ? await decodeImage(data) : "";
    } catch {
      return "";
    }
  };
  if (connection.provider === "gitlab" && avatarUrl) {
    const apiAvatar = `${connection.apiBaseUrl}/projects/${encodeURIComponent(projectId)}/avatar`;
    const dataUrl = await decode(apiAvatar) || await decode(avatarUrl);
    if (dataUrl) return { dataUrl, source: "project-avatar", path: "" };
  }
  try {
    const assets = await provider.fetchIconAssets({ apiBaseUrl: connection.apiBaseUrl, projectId, token, defaultBranch });
    for (const asset of assets.slice(0, 5)) {
      const dataUrl = await decode(asset.url, { accept: asset.accept });
      if (dataUrl) return { dataUrl, source: "repository-asset", path: asset.path };
    }
  } catch {
    // Contents permissions, an empty repo or a missing assets directory are not
    // pipeline errors. The caller renders the provider logo as the final fallback.
  }
  return { dataUrl: "", source: "provider", path: "" };
}

module.exports = { createFallbackIcon, fetchRepositoryIcon, resolveRepositoryIcon, MAX_IMAGE_BYTES };
