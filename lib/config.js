const fs = require("node:fs");
const path = require("node:path");
const paths = require("./paths");
const { PLATFORMS, PLATFORM_IDS } = require("./platforms");

const DEFAULT_CONFIG = {
  orgName: "Публикатор",
  demoMode: false,
  platforms: Object.fromEntries(
    PLATFORM_IDS.map((id) => [id, { enabled: true, url: "" }]),
  ),
};

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

function mergeConfig(raw) {
  const base = clone(DEFAULT_CONFIG);
  if (!raw || typeof raw !== "object") return base;

  if (typeof raw.orgName === "string" && raw.orgName.trim()) {
    base.orgName = raw.orgName.trim().slice(0, 80);
  }
  if (typeof raw.demoMode === "boolean") base.demoMode = raw.demoMode;

  for (const id of PLATFORM_IDS) {
    const source = raw.platforms?.[id];
    if (!source || typeof source !== "object") continue;
    if (typeof source.enabled === "boolean") base.platforms[id].enabled = source.enabled;
    if (typeof source.url === "string") base.platforms[id].url = source.url.trim();
  }
  return base;
}

function load() {
  try {
    const raw = JSON.parse(fs.readFileSync(paths.config, "utf8"));
    return mergeConfig(raw);
  } catch {
    return clone(DEFAULT_CONFIG);
  }
}

function normalizeUrl(value) {
  const text = String(value ?? "").trim();
  if (!text) return "";
  let candidate = text;
  if (!/^https?:\/\//i.test(candidate)) candidate = `https://${candidate}`;
  let url;
  try {
    url = new URL(candidate);
  } catch {
    throw new Error("Ссылка указана неверно. Нужен адрес вида https://…");
  }
  if (!["http:", "https:"].includes(url.protocol)) {
    throw new Error("Ссылка должна начинаться с http:// или https://");
  }
  return url.toString().replace(/\/$/, "");
}

function save(input) {
  const current = load();
  const next = clone(current);

  if (input && typeof input.orgName === "string" && input.orgName.trim()) {
    next.orgName = input.orgName.trim().slice(0, 80);
  }
  if (input && typeof input.demoMode === "boolean") {
    next.demoMode = input.demoMode;
  }

  if (input?.platforms && typeof input.platforms === "object") {
    for (const id of PLATFORM_IDS) {
      const source = input.platforms[id];
      if (!source || typeof source !== "object") continue;
      if (typeof source.enabled === "boolean") next.platforms[id].enabled = source.enabled;
      if (typeof source.url === "string") {
        next.platforms[id].url = normalizeUrl(source.url);
      }
    }
  }

  const tmp = `${paths.config}.${process.pid}.tmp`;
  fs.mkdirSync(path.dirname(paths.config), { recursive: true });
  fs.writeFileSync(tmp, JSON.stringify(next, null, 2), "utf8");
  fs.renameSync(tmp, paths.config);
  return next;
}

function publicConfig() {
  const config = load();
  return {
    orgName: config.orgName,
    demoMode: config.demoMode,
    platforms: Object.fromEntries(
      PLATFORM_IDS.map((id) => {
        const meta = PLATFORMS[id];
        const item = config.platforms[id];
        return [
          id,
          {
            id,
            name: meta.name,
            short: meta.short,
            badgeClass: meta.badgeClass,
            color: meta.color,
            description: meta.description,
            placeholder: meta.placeholder,
            hint: meta.hint,
            url: item.url,
            enabled: item.enabled,
            configured: Boolean(item.url),
          },
        ];
      }),
    ),
  };
}

module.exports = { load, save, publicConfig, normalizeUrl, DEFAULT_CONFIG };
