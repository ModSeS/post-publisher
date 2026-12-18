const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const paths = require("./paths");
const config = require("./config");
const history = require("./history");
const status = require("./status");
const browser = require("./browser");
const publishers = require("./publishers");
const { PLATFORMS, PLATFORM_IDS } = require("./platforms");
const { delay, normalize } = require("./publishers/base");

const jobs = new Map();
const MAX_JOBS = 80;

function makeId() {
  const now = new Date();
  const pad = (value) => String(value).padStart(2, "0");
  const stamp =
    `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}_` +
    `${pad(now.getHours())}-${pad(now.getMinutes())}-${pad(now.getSeconds())}`;
  return `${stamp}_${crypto.randomBytes(2).toString("hex")}`;
}

function trimJobCache() {
  if (jobs.size <= MAX_JOBS) return;
  const oldest = [...jobs.values()].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  while (oldest.length && jobs.size > MAX_JOBS) {
    jobs.delete(oldest.shift().id);
  }
}

function sanitizeResult(result) {
  if (!result) return result;
  return {
    status: result.status,
    message: result.message ?? "",
    url: result.url ?? null,
    warnings: result.warnings ?? [],
    diagnostics: result.diagnostics ?? null,
    editUrl: result.editUrl ?? null,
    manualUrl: result.manualUrl ?? null,
    at: result.at ?? null,
  };
}

function normalizeMedia(media, images) {
  if (Array.isArray(media)) {
    return media.map((item) => ({
      ...item,
      kind: item.kind === "video" ? "video" : "image",
    }));
  }
  return (images ?? []).map((image) => ({ ...image, kind: "image" }));
}

function mediaOf(job) {
  return Array.isArray(job.media) ? job.media : normalizeMedia(null, job.images);
}

function publicJob(job) {
  const media = mediaOf(job).map((item) => ({
    name: item.name,
    url: `/media/${job.id}/${item.file}`,
    kind: item.kind,
  }));
  return {
    id: job.id,
    createdAt: job.createdAt,
    updatedAt: job.updatedAt,
    status: job.status,
    demo: job.demo,
    text: job.text,
    media,
    images: media.filter((item) => item.kind === "image"),
    platforms: job.platforms,
    results: Object.fromEntries(
      Object.entries(job.results).map(([platform, result]) => [platform, sanitizeResult(result)]),
    ),
    current: job.current,
  };
}

function historyRecord(job) {
  return {
    id: job.id,
    createdAt: job.createdAt,
    updatedAt: job.updatedAt,
    text: job.text,
    demo: job.demo,
    media: mediaOf(job).map((item) => ({
      name: item.name,
      file: item.file,
      kind: item.kind,
    })),
    platforms: job.platforms,
    results: Object.fromEntries(
      Object.entries(job.results).map(([platform, result]) => [
        platform,
        sanitizeResult(result),
      ]),
    ),
    status: job.status,
  };
}

function persist(job) {
  job.updatedAt = new Date().toISOString();
  history.update(job.id, historyRecord(job));
}

function createJob({ text, media, images, platforms, demo, id = makeId() }) {
  const job = {
    id,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    status: "running",
    demo: Boolean(demo),
    text,
    media: normalizeMedia(media, images),
    platforms,
    results: Object.fromEntries(
      platforms.map((platform) => [
        platform,
        { status: "pending", message: "В очереди", at: new Date().toISOString() },
      ]),
    ),
    current: null,
  };

  jobs.set(id, job);
  trimJobCache();
  history.add(historyRecord(job));
  return job;
}

function configuredUrl(platform) {
  const cfg = config.load();
  return cfg.platforms[platform]?.url ?? "";
}

async function publishOne(job, platform, context) {
  if (job.demo) {
    await delay(900 + Math.floor(Math.random() * 900));
    return {
      url: null,
      message: "Тестовый режим: публикация не отправлялась.",
    };
  }

  const targetUrl = configuredUrl(platform);
  if (!targetUrl) {
    throw Object.assign(new Error("Укажите ссылку на сообщество в настройках."), {
      code: "NOT_CONFIGURED",
    });
  }

  return publishers.publish(platform, {
    context,
    text: job.text,
    media: mediaOf(job).map((item) => ({
      name: item.name,
      path: item.path,
      kind: item.kind,
    })),
    targetUrl,
    jobId: job.id,
  });
}

async function run(job) {
  let context = null;
  try {
    if (!job.demo) {
      context = await browser.ensureContext();
    }
  } catch (error) {
    const message = `Не удалось открыть окно браузера: ${error.message}`;
    for (const platform of job.platforms) {
      job.results[platform] = {
        status: "error",
        message,
        at: new Date().toISOString(),
      };
    }
    job.status = "failed";
    persist(job);
    return;
  }

  for (const platform of job.platforms) {
    job.current = platform;
    job.results[platform] = {
      status: "running",
      message: "Публикуем…",
      at: new Date().toISOString(),
    };
    persist(job);

    try {
      const result = await publishOne(job, platform, context);
      job.results[platform] = {
        status: "success",
        message: result.message || "Опубликовано.",
        url: result.url ?? null,
        warnings: result.warnings ?? [],
        at: new Date().toISOString(),
      };
      if (!job.demo) {
        status.set(platform, "connected", "Публикация выполнена, вход сохранён.");
      }
    } catch (error) {
      const code = error.code;
      if (code === "LOGIN_REQUIRED") {
        status.set(platform, "needs_login", error.message);
        job.results[platform] = {
          status: "login",
          message: error.message,
          manualUrl: PLATFORMS[platform].loginUrl,
          at: new Date().toISOString(),
        };
      } else {
        job.results[platform] = {
          status: "error",
          message: normalize(error.message || "Неизвестная ошибка.").slice(0, 700),
          diagnostics: error.details?.screenshot
            ? {
                screenshot: error.details.screenshot,
                html: error.details.html ?? null,
              }
            : null,
          editUrl: error.details?.editUrl ?? null,
          manualUrl: error.details?.needsManual
            ? error.details.editUrl ?? configuredUrl(platform)
            : configuredUrl(platform),
          at: new Date().toISOString(),
        };
      }
    }
    persist(job);
  }

  job.current = null;
  const results = Object.values(job.results);
  const success = results.filter((result) => result.status === "success").length;
  const failed = results.filter((result) => ["error", "login"].includes(result.status)).length;

  if (job.demo) job.status = "demo";
  else if (success === results.length) job.status = "success";
  else if (success > 0) job.status = "partial";
  else job.status = "failed";

  if (failed === 0) {
    for (const platform of job.platforms) {
      if (!job.demo) status.set(platform, "connected", "Публикация выполнена, вход сохранён.");
    }
  }

  persist(job);
}

function start(job) {
  setImmediate(() => {
    run(job).catch((error) => {
      job.status = "failed";
      job.current = null;
      for (const platform of job.platforms) {
        if (job.results[platform]?.status === "pending" || job.results[platform]?.status === "running") {
          job.results[platform] = {
            status: "error",
            message: normalize(error.message || "Внутренняя ошибка."),
            at: new Date().toISOString(),
          };
        }
      }
      persist(job);
    });
  });
  return job;
}

function get(id) {
  return jobs.get(id) ?? null;
}

function hasRunning() {
  for (const job of jobs.values()) {
    if (job && job.status === "running") return true;
  }
  return false;
}

function recoverInterrupted() {
  const now = new Date().toISOString();
  const message =
    "Публикация прервана: программа была закрыта или перезапущена. Повторите попытку.";
  let changed = 0;

  for (const item of history.readAll()) {
    if (!item || item.status !== "running" || jobs.has(item.id)) continue;

    const results = { ...(item.results ?? {}) };
    for (const [platform, result] of Object.entries(results)) {
      if (result?.status !== "pending" && result?.status !== "running") continue;
      results[platform] = {
        ...result,
        status: "error",
        message,
        url: result.url ?? null,
        warnings: result.warnings ?? [],
        diagnostics: result.diagnostics ?? null,
        editUrl: null,
        manualUrl: result.manualUrl ?? null,
        at: now,
      };
    }

    const values = Object.values(results);
    const success = values.filter((result) => result?.status === "success").length;
    const jobStatus =
      values.length > 0 && success === values.length
        ? "success"
        : success > 0
          ? "partial"
          : "failed";

    history.update(item.id, { results, status: jobStatus });
    changed += 1;
  }

  return changed;
}

function retryFromHistory(historyId, platforms) {
  const item = history.get(historyId);
  if (!item) throw new Error("Публикация не найдена в истории.");
  const dir = path.join(paths.posts, item.id);
  const media = normalizeMedia(item.media, item.images)
    .map((entry) => {
      const filePath = path.join(dir, entry.file);
      return {
        name: entry.name,
        file: entry.file,
        kind: entry.kind,
        path: filePath,
      };
    })
    .filter((entry) => fs.existsSync(entry.path));

  const job = createJob({
    text: item.text,
    media,
    platforms,
    demo: config.load().demoMode,
  });
  return start(job);
}

function listPlatforms() {
  return PLATFORM_IDS.map((id) => PLATFORMS[id]);
}

module.exports = {
  createJob,
  start,
  get,
  hasRunning,
  recoverInterrupted,
  publicJob,
  retryFromHistory,
  listPlatforms,
  makeId,
  mediaOf,
  normalizeMedia,
};
