const fs = require("node:fs");
const paths = require("./paths");

const MAX_ITEMS = 200;

function readAll() {
  try {
    const raw = JSON.parse(fs.readFileSync(paths.history, "utf8"));
    return Array.isArray(raw) ? raw : [];
  } catch {
    return [];
  }
}

function writeAll(items) {
  const tmp = `${paths.history}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(items.slice(0, MAX_ITEMS), null, 2), "utf8");
  fs.renameSync(tmp, paths.history);
}

function add(item) {
  const items = readAll();
  items.unshift(item);
  writeAll(items);
  return item;
}

function update(id, patch) {
  const items = readAll();
  const index = items.findIndex((item) => item.id === id);
  if (index === -1) return null;
  items[index] = { ...items[index], ...patch, updatedAt: new Date().toISOString() };
  writeAll(items);
  return items[index];
}

function get(id) {
  return readAll().find((item) => item.id === id) ?? null;
}

function itemMedia(item) {
  const source = Array.isArray(item.media)
    ? item.media
    : (item.images ?? []).map((image) => ({ ...image, kind: "image" }));
  return source.map((entry) => ({
    name: entry.name,
    kind: entry.kind === "video" ? "video" : "image",
    url: `/media/${item.id}/${entry.file}`,
    file: entry.file,
  }));
}

function toPublic(item, { compact = false } = {}) {
  if (!item) return null;
  const media = itemMedia(item);
  const base = {
    id: item.id,
    createdAt: item.createdAt,
    updatedAt: item.updatedAt ?? null,
    text: compact ? String(item.text ?? "").slice(0, 220) : item.text,
    media,
    images: media.filter((entry) => entry.kind === "image"),
    platforms: item.platforms ?? [],
    results: item.results ?? {},
    status: item.status ?? "unknown",
    demo: Boolean(item.demo),
  };
  return base;
}

function list(limit = 40) {
  return readAll().slice(0, limit).map((item) => toPublic(item, { compact: true }));
}

module.exports = { add, update, get, list, toPublic, readAll };
