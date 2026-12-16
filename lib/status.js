const fs = require("node:fs");
const paths = require("./paths");
const { PLATFORM_IDS } = require("./platforms");

let cache = null;

function load() {
  if (cache) return cache;
  const base = Object.fromEntries(
    PLATFORM_IDS.map((id) => [id, { state: "unknown", checkedAt: null, message: "" }]),
  );
  try {
    const raw = JSON.parse(fs.readFileSync(paths.status, "utf8"));
    for (const id of PLATFORM_IDS) {
      const item = raw?.[id];
      if (!item || typeof item !== "object") continue;
      if (["connected", "needs_login", "unknown"].includes(item.state)) {
        base[id].state = item.state;
      }
      if (typeof item.checkedAt === "string") base[id].checkedAt = item.checkedAt;
      if (typeof item.message === "string") base[id].message = item.message.slice(0, 300);
    }
  } catch {
    // первый запуск
  }
  cache = base;
  return cache;
}

function persist() {
  const tmp = `${paths.status}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(cache, null, 2), "utf8");
  fs.renameSync(tmp, paths.status);
}

function set(platform, state, message = "") {
  if (!PLATFORM_IDS.includes(platform)) return;
  const data = load();
  data[platform] = {
    state,
    message: String(message ?? "").slice(0, 300),
    checkedAt: new Date().toISOString(),
  };
  persist();
}

function getAll() {
  return load();
}

function get(platform) {
  return load()[platform] ?? { state: "unknown", checkedAt: null, message: "" };
}

module.exports = { set, get, getAll };
