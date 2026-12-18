const pkg = require("../package.json");
const { envValue } = require("./env");

const REPO = "ModSeS/post-publisher";
const RELEASES_URL = `https://github.com/${REPO}/releases`;
const API_URL = `https://api.github.com/repos/${REPO}/releases/latest`;
const CACHE_MS = 5 * 60 * 1000;
const TIMEOUT_MS = 8000;

let cache = null;

function normalizeVersion(value) {
  let version = String(value ?? "").trim();
  if (/^v/i.test(version)) version = version.slice(1);
  const cut = version.search(/[-+]/);
  if (cut > 0) version = version.slice(0, cut);
  return version;
}

function versionParts(value) {
  const parts = [];
  for (const piece of normalizeVersion(value).split(".")) {
    const match = /^\d+/.exec(piece);
    if (!match) break;
    parts.push(Number(match[0]));
  }
  return parts;
}

function compareVersions(left, right) {
  const a = versionParts(left);
  const b = versionParts(right);
  const length = Math.max(a.length, b.length);
  for (let index = 0; index < length; index += 1) {
    const va = a[index] ?? 0;
    const vb = b[index] ?? 0;
    if (va !== vb) return va < vb ? -1 : 1;
  }
  return 0;
}

function currentVersion() {
  return normalizeVersion(envValue("PUBLISHER_APP_VERSION") || pkg.version);
}

function isPackaged() {
  return Boolean(envValue("PUBLISHER_LAUNCHER"));
}

async function fetchLatestRelease() {
  const response = await fetch(API_URL, {
    headers: {
      Accept: "application/vnd.github+json",
      "User-Agent": `post-publisher/${currentVersion()}`,
    },
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (response.status === 404) return null;
  if (!response.ok) {
    throw new Error(`GitHub ответил с ошибкой ${response.status}.`);
  }
  return response.json();
}

async function check({ force = false } = {}) {
  const current = currentVersion();
  if (!force && cache && Date.now() - cache.at < CACHE_MS) {
    return cache.value;
  }

  let result;
  try {
    const release = await fetchLatestRelease();
    if (!release) {
      result = {
        current,
        latest: null,
        updateAvailable: false,
        url: RELEASES_URL,
        packaged: isPackaged(),
        message: "На GitHub пока нет ни одного релиза.",
      };
    } else {
      const latest = normalizeVersion(release.tag_name);
      result = {
        current,
        latest,
        updateAvailable: compareVersions(latest, current) > 0,
        name: release.name || release.tag_name || "",
        notes: String(release.body || "").slice(0, 4000),
        url: release.html_url || RELEASES_URL,
        publishedAt: release.published_at || null,
        packaged: isPackaged(),
      };
    }
  } catch (error) {
    result = {
      current,
      latest: null,
      updateAvailable: false,
      url: RELEASES_URL,
      packaged: isPackaged(),
      error:
        error?.name === "TimeoutError"
          ? "GitHub не ответил вовремя."
          : error?.message || String(error),
    };
  }

  cache = { at: Date.now(), value: result };
  return result;
}

module.exports = {
  REPO,
  RELEASES_URL,
  compareVersions,
  normalizeVersion,
  currentVersion,
  isPackaged,
  check,
};
