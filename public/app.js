/* global fetch, FormData, URL, navigator, localStorage */

const PLATFORM_ORDER = ["vk", "ok", "max", "dzen"];
const MAX_TEXT = 4000;
const MAX_IMAGES = 10;
const MAX_VIDEOS = 3;
const MAX_IMAGE_SIZE = 20 * 1024 * 1024;
const MAX_VIDEO_SIZE = 200 * 1024 * 1024;
const VIDEO_EXTENSIONS = /\.(mp4|mov|webm|avi|mkv|mpe?g|3gp|wmv|flv)$/i;
const IMAGE_EXTENSIONS = /\.(jpe?g|png|webp|gif)$/i;

const HISTORY_LABELS = {
  success: "Опубликовано",
  partial: "Частично",
  failed: "Ошибка",
  demo: "Тест",
  running: "Идёт публикация",
};

const RESULT_LABELS = {
  pending: "В очереди",
  running: "Публикуем",
  success: "Опубликовано",
  error: "Ошибка",
  login: "Нужен вход",
};

const state = {
  config: null,
  statuses: {},
  selected: new Set(),
  files: [],
  job: null,
  jobId: null,
  pollTimer: null,
  elapsedTimer: null,
  startedAt: null,
  finishedJobId: null,
  login: null,
  settingsDraft: null,
  pendingHighlight: [],
  toastTimer: null,
  historyLoading: false,
  update: null,
};

const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];

function esc(value) {
  return String(value ?? "").replace(/[&<>"']/g, (char) => {
    return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[char];
  });
}

function platformMeta(id) {
  return state.config?.platforms?.[id] ?? { id, name: id, short: id, badgeClass: "", color: "#333" };
}

function statusOf(id) {
  return state.statuses?.[id] ?? { state: "unknown", message: "", checkedAt: null };
}

function platformStatus(id, { verbose = false } = {}) {
  const meta = platformMeta(id);
  const current = statusOf(id);
  if (current.state === "connected") {
    const date = verbose && current.checkedAt ? ` · ${formatDate(current.checkedAt)}` : "";
    return { state: "connected", text: `Вход сохранён${date}` };
  }
  if (current.state === "needs_login") return { state: "needs_login", text: "Нужно войти" };
  if (!meta.configured) return { state: "unknown", text: "Ссылка не указана" };
  return { state: "unknown", text: "Вход не проверен" };
}

function formatDate(iso) {
  if (!iso) return "";
  try {
    return new Intl.DateTimeFormat("ru-RU", {
      day: "numeric",
      month: "long",
      hour: "2-digit",
      minute: "2-digit",
    }).format(new Date(iso));
  } catch {
    return "";
  }
}

function formatElapsed(ms) {
  const total = Math.max(0, Math.floor(ms / 1000));
  const minutes = Math.floor(total / 60);
  const seconds = total % 60;
  return `${minutes}:${String(seconds).padStart(2, "0")}`;
}

async function api(url, options = {}) {
  const headers = { ...(options.headers ?? {}) };
  if (options.body && !(options.body instanceof FormData)) {
    headers["Content-Type"] = "application/json";
  }
  const response = await fetch(url, { ...options, headers });
  const type = response.headers.get("content-type") ?? "";
  let data;
  if (type.includes("application/json")) {
    data = await response.json().catch(() => ({}));
  } else {
    data = { error: await response.text().catch(() => "") };
  }
  if (!response.ok) {
    const error = new Error(data.error || `Ошибка запроса (${response.status})`);
    error.status = response.status;
    error.data = data;
    throw error;
  }
  return data;
}

function showToast(message, type = "info") {
  const toast = $("#toast");
  const icon = $("#toastIcon");
  $("#toastText").textContent = message;
  toast.classList.remove("hidden", "success", "error");
  if (type === "success") toast.classList.add("success");
  if (type === "error") toast.classList.add("error");
  icon.textContent = type === "success" ? "✓" : type === "error" ? "!" : "i";
  clearTimeout(state.toastTimer);
  state.toastTimer = setTimeout(
    () => toast.classList.add("hidden"),
    type === "error" ? 6500 : 4200,
  );
}

function updateStorageKey(version) {
  return `publisher-update-dismissed-${version}`;
}

function renderUpdate(info) {
  state.update = info;
  const banner = $("#updateBanner");
  const latest = info?.latest;
  const dismissed = latest && localStorage.getItem(updateStorageKey(latest)) === "1";
  const show = Boolean(info?.updateAvailable && latest && !dismissed);
  banner.classList.toggle("hidden", !show);
  if (show) {
    $("#updateText").textContent = info.packaged
      ? `Версия ${latest} уже на GitHub. Закройте окно программы и откройте его снова — обновление установится автоматически.`
      : `Версия ${latest} уже на GitHub. Скачайте новую сборку или обновите папку программы.`;
    $("#updateLink").href =
      info.url || "https://github.com/ModSeS/post-publisher/releases";
  }

  const versionLabel = $("#appVersion");
  if (versionLabel) {
    versionLabel.textContent = info?.current ?? state.config?.version ?? "";
  }

  const status = $("#updateStatus");
  if (status) {
    if (info?.error) {
      status.textContent = `Не удалось проверить обновления: ${info.error}`;
    } else if (!info?.latest) {
      status.textContent = info?.message || "На GitHub пока нет релизов.";
    } else if (info.updateAvailable) {
      status.textContent = `Доступна версия ${info.latest}. Перезапустите программу, чтобы обновиться.`;
    } else {
      status.textContent = "Установлена последняя версия.";
    }
  }
}

async function checkUpdate(force = false) {
  try {
    const info = await api(`/api/update${force ? "?force=1" : ""}`);
    renderUpdate(info);
    return info;
  } catch (error) {
    renderUpdate({
      current: state.config?.version ?? "",
      updateAvailable: false,
      packaged: Boolean(state.config?.packaged),
      error: error.message,
    });
    return null;
  }
}

function setPublishBusy(busy) {
  const button = $("#publishBtn");
  if (busy) {
    button.disabled = true;
    button.innerHTML = '<span class="spinner light"></span><span>Публикуем…</span>';
  } else {
    button.disabled = false;
    button.innerHTML =
      '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m21 3-7.2 18-3.7-7.1L3 10.2 21 3Z" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/><path d="M10.1 13.9 21 3" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg><span>Опубликовать</span>';
  }
}

function updateCounter() {
  const value = $("#postText").value;
  const length = [...value].length;
  const text = `${length} / ${MAX_TEXT}`;
  $("#charCount").textContent = text;
  $("#limitPill").textContent = text;
  $("#limitPill").classList.toggle("near", length > MAX_TEXT - 350);
}

function saveSelected() {
  try {
    localStorage.setItem("publisher-selected", JSON.stringify([...state.selected]));
  } catch {
    // localStorage может быть отключён — не критично
  }
}

function defaultSelected() {
  if (!state.config) return [];
  const platforms = PLATFORM_ORDER.map((id) => state.config.platforms[id]).filter(Boolean);
  const configured = platforms.filter((item) => item.configured).map((item) => item.id);
  if (configured.length) return configured;
  return platforms.filter((item) => item.enabled).map((item) => item.id);
}

function updateSelectAllLabel() {
  const all = PLATFORM_ORDER.filter((id) => state.config?.platforms?.[id]);
  const allSelected = all.length > 0 && all.every((id) => state.selected.has(id));
  $("#selectAllBtn").textContent = allSelected ? "Снять все" : "Выбрать все";
}

function renderPlatformList() {
  if (!state.config) return;
  const container = $("#platformList");
  container.innerHTML = PLATFORM_ORDER.map((id) => {
    const meta = platformMeta(id);
    if (!meta.id) return "";
    const status = platformStatus(id);
    const selected = state.selected.has(id);
    const loginButton =
      meta.configured && status.state !== "connected"
        ? `<button class="platform-login" type="button" data-login="${id}">Войти</button>`
        : !meta.configured
          ? `<button class="platform-login" type="button" data-open-settings="1">Настроить</button>`
          : "";
    return `
      <div class="platform-row ${selected ? "selected" : ""}" data-platform="${id}">
        <label class="platform-main">
          <input type="checkbox" data-platform-toggle="${id}" ${selected ? "checked" : ""} />
          <span class="platform-badge ${esc(meta.badgeClass)}">${esc(meta.short)}</span>
          <span class="platform-info">
            <span class="platform-name">${esc(meta.name)} <span class="platform-desc">${esc(meta.description)}</span></span>
            <span class="platform-status">
              <i class="status-dot ${status.state}"></i>${esc(status.text)}
            </span>
          </span>
          <span class="switch" aria-hidden="true"></span>
        </label>
        ${loginButton}
      </div>`;
  }).join("");

  updateSelectAllLabel();
}

function bindPlatformList() {
  $("#platformList").addEventListener("change", (event) => {
    const input = event.target.closest("[data-platform-toggle]");
    if (!input) return;
    const id = input.dataset.platformToggle;
    if (input.checked) state.selected.add(id);
    else state.selected.delete(id);
    const row = input.closest(".platform-row");
    row?.classList.toggle("selected", input.checked);
    saveSelected();
    updateSelectAllLabel();
  });

  $("#platformList").addEventListener("click", (event) => {
    const loginButton = event.target.closest("[data-login]");
    if (loginButton) {
      event.preventDefault();
      event.stopPropagation();
      startLogin(loginButton.dataset.login);
      return;
    }
    const settingsButton = event.target.closest("[data-open-settings]");
    if (settingsButton) {
      event.preventDefault();
      openSettings();
    }
  });
}

function updateOnboarding() {
  if (!state.config) return;
  const anyConfigured = PLATFORM_ORDER.some((id) => state.config.platforms[id]?.configured);
  const show = !anyConfigured && !state.config.demoMode;
  $("#onboarding").classList.toggle("hidden", !show);
}

function updateDemoUI() {
  if (!state.config) return;
  const demo = Boolean(state.config.demoMode);
  $("#demoBadge").classList.toggle("hidden", !demo);
  $("#publishHint").textContent = demo
    ? "Тестовый режим: текст, фото и видео никуда не отправятся."
    : "Откроется отдельное окно браузера. Не закрывайте его до завершения.";
  $("#demoToggle").checked = demo;
  updateOnboarding();
}

function renderSettings() {
  if (!state.config) return;
  const container = $("#settingsPlatforms");
  container.innerHTML = PLATFORM_ORDER.map((id) => {
    const meta = platformMeta(id);
    if (!meta.id) return "";
    const status = platformStatus(id, { verbose: true });
    const value = state.settingsDraft?.[id] ?? meta.url ?? "";
    return `
      <div class="settings-platform" data-settings-platform="${id}">
        <div class="settings-platform-head">
          <span class="platform-badge ${esc(meta.badgeClass)}">${esc(meta.short)}</span>
          <div class="settings-platform-title">
            <strong>${esc(meta.name)}</strong>
            <span data-settings-status="${id}"><i class="status-dot ${status.state}"></i>${esc(status.text)}</span>
          </div>
          <button class="btn tiny secondary" type="button" data-login="${id}" title="${
            status.state === "connected" ? "Войти в другой аккаунт" : "Войти в аккаунт"
          }">${status.state === "connected" ? "Сменить" : "Войти"}</button>
        </div>
        <input
          class="text-input"
          type="url"
          inputmode="url"
          spellcheck="false"
          autocomplete="off"
          data-settings-url="${id}"
          value="${esc(value)}"
          placeholder="${esc(meta.placeholder)}"
        />
        <p class="hint">${esc(meta.hint)}</p>
      </div>`;
  }).join("");

  $("#dataFolder").textContent = state.config.dataFolder ?? "";
  $("#demoToggle").checked = Boolean(state.config.demoMode);
  for (const id of state.pendingHighlight) {
    container
      .querySelector(`[data-settings-url="${id}"]`)
      ?.classList.add("invalid");
  }
  state.pendingHighlight = [];
}

function bindSettings() {
  $("#settingsPlatforms").addEventListener("click", (event) => {
    const button = event.target.closest("[data-login]");
    if (button) startLogin(button.dataset.login);
  });

  $("#settingsPlatforms").addEventListener("input", (event) => {
    const input = event.target.closest("[data-settings-url]");
    if (!input) return;
    if (!state.settingsDraft) state.settingsDraft = {};
    state.settingsDraft[input.dataset.settingsUrl] = input.value.trim();
    input.classList.remove("invalid");
  });
}

function captureSettingsDraft() {
  if (!state.settingsDraft) state.settingsDraft = {};
  for (const input of $$("[data-settings-url]")) {
    state.settingsDraft[input.dataset.settingsUrl] = input.value.trim();
  }
}

function updateSettingsStatuses() {
  for (const id of PLATFORM_ORDER) {
    const element = document.querySelector(`[data-settings-status="${id}"]`);
    if (!element) continue;
    const status = platformStatus(id, { verbose: true });
    element.innerHTML = `<i class="status-dot ${status.state}"></i>${esc(status.text)}`;
  }
}

async function clearAllSessions() {
  if (state.job?.status === "running") {
    showToast("Дождитесь окончания публикации, затем попробуйте снова.", "error");
    return;
  }
  const confirmed = window.confirm(
    "Очистить все сессии аккаунтов? Сохранённые входы во ВКонтакте, Одноклассники, MAX и Дзен будут удалены. Ссылки на сообщества и история публикаций останутся.",
  );
  if (!confirmed) return;

  const button = $("#clearSessionsBtn");
  button.disabled = true;
  button.textContent = "Очищаем сессии…";
  try {
    const data = await api("/api/sessions/clear", { method: "POST" });
    state.statuses = data.statuses ?? {};
    if (state.config) state.config.statuses = state.statuses;
    if (state.login) closeLogin();
    renderPlatformList();
    updateSettingsStatuses();
    showToast("Все сессии аккаунтов очищены. Войдите в аккаунты заново.", "success");
  } catch (error) {
    showToast(error.message, "error");
  } finally {
    button.disabled = false;
    button.textContent = "Очистить все сессии";
  }
}

function openSettings() {
  if (!state.config) return;
  state.settingsDraft = {};
  renderSettings();
  $("#settingsOverlay").classList.remove("hidden");
  setTimeout(() => {
    const firstEmpty = $$("[data-settings-url]").find((input) => !input.value.trim());
    (firstEmpty ?? $("[data-settings-url]"))?.focus();
  }, 80);
}

function closeSettings() {
  $("#settingsOverlay").classList.add("hidden");
  state.settingsDraft = null;
}

async function saveSettings() {
  captureSettingsDraft();
  const platforms = {};
  for (const id of PLATFORM_ORDER) {
    platforms[id] = { url: state.settingsDraft?.[id] ?? "" };
  }

  const button = $("#saveSettingsBtn");
  button.disabled = true;
  button.textContent = "Сохраняем…";
  try {
    const data = await api("/api/config", {
      method: "PUT",
      body: JSON.stringify({
        platforms,
        demoMode: $("#demoToggle").checked,
      }),
    });
    state.config = data;
    state.statuses = data.statuses ?? state.statuses;
    state.selected = new Set([...state.selected].filter((id) => state.config.platforms[id]));
    if (!state.selected.size) {
      state.selected = new Set(defaultSelected());
    }
    saveSelected();
    renderPlatformList();
    updateDemoUI();
    updateSettingsStatuses();
    closeSettings();
    showToast("Настройки сохранены.", "success");
  } catch (error) {
    showToast(error.message, "error");
  } finally {
    button.disabled = false;
    button.textContent = "Сохранить";
  }
}

function renderPreviews() {
  const container = $("#previews");
  container.innerHTML = state.files
    .map((item) => {
      const media =
        item.kind === "video"
          ? `<video src="${item.url}#t=0.1" muted playsinline preload="metadata"></video>
             <span class="preview-play" aria-hidden="true">▶</span>
             <span class="preview-kind">Видео</span>`
          : `<img src="${item.url}" alt="${esc(item.file.name)}" />`;
      const label = item.kind === "video" ? "Видео" : "Фото";
      return `
        <div class="preview ${item.kind}" title="${esc(item.file.name)}">
          ${media}
          <span class="sr-only">${label}: ${esc(item.file.name)}</span>
          <button type="button" data-remove-file="${item.id}" aria-label="Удалить ${esc(item.file.name)}">×</button>
        </div>`;
    })
    .join("");

  $("#mediaHint").classList.toggle(
    "hidden",
    !state.files.some((item) => item.kind === "video"),
  );
}

function mediaKind(file) {
  if (/^video\//i.test(file.type) || VIDEO_EXTENSIONS.test(file.name)) return "video";
  if (/^image\/(jpeg|png|webp|gif)$/i.test(file.type) || IMAGE_EXTENSIONS.test(file.name)) {
    return "image";
  }
  return "";
}

function countMedia(kind) {
  return state.files.filter((item) => item.kind === kind).length;
}

function addFiles(fileList) {
  const incoming = [...fileList];
  let skipped = 0;
  let tooBig = 0;
  let overflow = false;

  for (const file of incoming) {
    const kind = mediaKind(file);
    if (!kind) {
      skipped += 1;
      continue;
    }
    if (kind === "image" && file.size > MAX_IMAGE_SIZE) {
      tooBig += 1;
      continue;
    }
    if (kind === "video" && file.size > MAX_VIDEO_SIZE) {
      tooBig += 1;
      continue;
    }
    if (kind === "image" && countMedia("image") >= MAX_IMAGES) {
      overflow = true;
      continue;
    }
    if (kind === "video" && countMedia("video") >= MAX_VIDEOS) {
      overflow = true;
      continue;
    }
    state.files.push({
      id: `${Date.now()}-${Math.random().toString(16).slice(2)}`,
      file,
      url: URL.createObjectURL(file),
      kind,
    });
  }

  renderPreviews();
  if (skipped) {
    showToast(
      "Некоторые файлы пропущены: нужны JPG, PNG, WebP, GIF или MP4, MOV, WebM, AVI, MKV.",
      "error",
    );
  }
  if (tooBig) {
    showToast("Файл слишком большой: фото — до 20 МБ, видео — до 200 МБ.", "error");
  }
  if (overflow) {
    showToast(`Можно прикрепить не больше ${MAX_IMAGES} фото и ${MAX_VIDEOS} видео.`, "error");
  }
}

function removeFile(id) {
  const index = state.files.findIndex((item) => item.id === id);
  if (index === -1) return;
  URL.revokeObjectURL(state.files[index].url);
  state.files.splice(index, 1);
  renderPreviews();
}

function clearFiles() {
  for (const item of state.files) URL.revokeObjectURL(item.url);
  state.files = [];
  renderPreviews();
  $("#fileInput").value = "";
}

function bindComposer() {
  const textarea = $("#postText");
  textarea.addEventListener("input", updateCounter);

  const dropzone = $("#dropzone");
  const fileInput = $("#fileInput");
  dropzone.addEventListener("click", () => fileInput.click());
  dropzone.addEventListener("keydown", (event) => {
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      fileInput.click();
    }
  });

  fileInput.addEventListener("change", () => {
    if (fileInput.files?.length) addFiles(fileInput.files);
    fileInput.value = "";
  });

  for (const eventName of ["dragenter", "dragover"]) {
    dropzone.addEventListener(eventName, (event) => {
      event.preventDefault();
      dropzone.classList.add("dragover");
    });
  }
  for (const eventName of ["dragleave", "drop"]) {
    dropzone.addEventListener(eventName, (event) => {
      event.preventDefault();
      dropzone.classList.remove("dragover");
    });
  }
  dropzone.addEventListener("drop", (event) => {
    if (event.dataTransfer?.files?.length) addFiles(event.dataTransfer.files);
  });

  $("#previews").addEventListener("click", (event) => {
    const button = event.target.closest("[data-remove-file]");
    if (button) removeFile(button.dataset.removeFile);
  });

  $("#selectAllBtn").addEventListener("click", () => {
    const all = PLATFORM_ORDER.filter((id) => state.config?.platforms?.[id]);
    const allSelected = all.every((id) => state.selected.has(id));
    state.selected = new Set(allSelected ? [] : all);
    saveSelected();
    renderPlatformList();
  });
}

function collectMissing() {
  if (state.config.demoMode) return [];
  return [...state.selected].filter((id) => !state.config.platforms[id]?.configured);
}

async function publish() {
  if (!state.config) return;
  if (state.job?.status === "running") return;

  const text = $("#postText").value.trim();
  if (!text && !state.files.length) {
    showToast("Добавьте текст, фотографии или видео.", "error");
    $("#postText").focus();
    return;
  }
  if (!state.selected.size) {
    showToast("Выберите хотя бы одну площадку.", "error");
    return;
  }

  const missing = collectMissing();
  if (missing.length) {
    state.pendingHighlight = missing;
    openSettings();
    showToast(`Укажите ссылки: ${missing.map((id) => platformMeta(id).name).join(", ")}.`, "error");
    return;
  }

  const form = new FormData();
  form.append("text", text);
  form.append("platforms", JSON.stringify([...state.selected]));
  for (const item of state.files) form.append("media", item.file, item.file.name);

  setPublishBusy(true);
  try {
    const data = await api("/api/publish", { method: "POST", body: form });
    showProgress(data.jobId);
  } catch (error) {
    setPublishBusy(false);
    if (error.data?.missing?.length) {
      state.pendingHighlight = error.data.missing;
      openSettings();
    }
    showToast(error.message, "error");
  }
}

function showProgress(jobId) {
  state.jobId = jobId;
  state.job = null;
  state.finishedJobId = null;
  state.startedAt = Date.now();
  $("#progressCard").classList.remove("hidden");
  $("#progressTitle").textContent = state.config?.demoMode ? "Тестовая публикация…" : "Публикуем…";
  $("#progressSub").textContent = "Площадки публикуются по очереди, это может занять до пары минут.";
  $("#elapsed").textContent = "0:00";
  $("#progressList").innerHTML = "";
  $("#progressActions").classList.add("hidden");
  setPublishBusy(true);

  clearInterval(state.elapsedTimer);
  state.elapsedTimer = setInterval(() => {
    if (!state.startedAt) return;
    $("#elapsed").textContent = formatElapsed(Date.now() - state.startedAt);
  }, 1000);

  $("#progressCard").scrollIntoView({ behavior: "smooth", block: "start" });
  clearTimeout(state.pollTimer);
  pollJob();
}

async function pollJob() {
  try {
    const job = await api(`/api/jobs/${state.jobId}`);
    state.job = job;
    renderProgress(job);
    if (job.status === "running") {
      clearTimeout(state.pollTimer);
      state.pollTimer = setTimeout(pollJob, 900);
    } else {
      finishProgress(job);
    }
  } catch (error) {
    clearTimeout(state.pollTimer);
    setPublishBusy(false);
    showToast(`Не удалось получить статус: ${error.message}`, "error");
  }
}

function resultLinks(platform, result) {
  const links = [];
  if (result.status === "success" && result.url) {
    links.push(
      `<a href="${esc(result.url)}" target="_blank" rel="noopener">Открыть сообщество</a>`,
    );
  }
  if (result.status === "login") {
    links.push(
      `<button type="button" data-progress-login="${platform}">Войти</button>`,
    );
  }
  if (result.manualUrl) {
    links.push(
      `<a href="${esc(result.manualUrl)}" target="_blank" rel="noopener">Открыть страницу</a>`,
    );
  }
  if (result.editUrl) {
    links.push(
      `<a href="${esc(result.editUrl)}" target="_blank" rel="noopener">Открыть черновик</a>`,
    );
  }
  if (result.diagnostics?.screenshot) {
    links.push(
      `<a href="${esc(result.diagnostics.screenshot)}" target="_blank" rel="noopener">Скриншот ошибки</a>`,
    );
  }
  return links.length ? `<div class="progress-links">${links.join("")}</div>` : "";
}

function renderProgress(job) {
  const results = Object.entries(job.results ?? {});
  const done = results.filter(([, result]) => result.status === "success").length;
  const failed = results.filter(([, result]) => ["error", "login"].includes(result.status)).length;
  const running = job.status === "running";

  if (running) {
    $("#progressTitle").textContent = job.demo ? "Тестовая публикация…" : "Публикуем…";
    $("#progressSub").textContent = `Готово ${done} из ${results.length}. Площадки публикуются по очереди.`;
  } else {
    const titles = {
      success: job.demo ? "Тест завершён" : "Опубликовано",
      partial: "Опубликовано частично",
      failed: "Не удалось опубликовать",
      demo: "Тест завершён",
      running: "Публикуем…",
    };
    $("#progressTitle").textContent = titles[job.status] ?? "Готово";
    $("#progressSub").textContent = job.demo
      ? "Тестовый режим: на площадки ничего не отправлено."
      : `Успешно ${done} из ${results.length}${failed ? `, с ошибками ${failed}` : ""}.`;
  }

  $("#progressList").innerHTML = results
    .map(([platform, result]) => {
      const meta = platformMeta(platform);
      let stateIcon = "";
      let stateClass = "pending";
      if (result.status === "running") {
        stateIcon = '<span class="spinner"></span>';
        stateClass = "running";
      } else if (result.status === "success") {
        stateIcon = "✓";
        stateClass = "success";
      } else if (result.status === "error") {
        stateIcon = "×";
        stateClass = "error";
      } else if (result.status === "login") {
        stateIcon = "!";
        stateClass = "login";
      } else {
        stateIcon = "·";
        stateClass = "pending";
      }

      const warnings = (result.warnings ?? [])
        .map((warning) => `<span class="progress-message warning">${esc(warning)}</span>`)
        .join("");
      const message = result.message || RESULT_LABELS[result.status] || "";
      const messageClass = result.status === "error" ? " error" : "";
      return `
        <div class="progress-row" data-progress-platform="${platform}">
          <span class="platform-badge ${esc(meta.badgeClass)}">${esc(meta.short)}</span>
          <div class="progress-info">
            <strong>${esc(meta.name)}</strong>
            <span class="progress-message${messageClass}">${esc(message)}</span>
            ${warnings}
            ${resultLinks(platform, result)}
          </div>
          <span class="progress-state ${stateClass}" aria-hidden="true">${stateIcon}</span>
        </div>`;
    })
    .join("");

  $("#progressList")
    .querySelectorAll("[data-progress-login]")
    .forEach((button) => {
      button.addEventListener("click", () => startLogin(button.dataset.progressLogin));
    });

  if (!running) {
    $("#progressActions").classList.remove("hidden");
    $("#retryBtn").classList.toggle("hidden", failed === 0);
    $("#copyTextBtn").classList.toggle("hidden", !job.text);
  }
}

function finishProgress(job) {
  if (state.finishedJobId === job.id) return;
  state.finishedJobId = job.id;
  clearInterval(state.elapsedTimer);
  state.elapsedTimer = null;
  if (state.startedAt) {
    $("#elapsed").textContent = formatElapsed(Date.now() - state.startedAt);
  }
  setPublishBusy(false);

  if (job.status === "success") {
    showToast(job.demo ? "Тест завершён. Ничего не отправлено." : "Готово! Пост опубликован везде.", "success");
  } else if (job.status === "partial") {
    showToast("Пост опубликован не на всех площадках. Проверьте сообщения.", "error");
  } else if (job.status === "demo") {
    showToast("Тест завершён. Ничего не отправлено.", "success");
  } else {
    showToast("Опубликовать не удалось. Проверьте сообщения и попробуйте снова.", "error");
  }

  refreshStatuses();
}

async function refreshStatuses() {
  try {
    state.statuses = await api("/api/status");
    renderPlatformList();
    updateSettingsStatuses();
  } catch {
    // статус не критичен для работы
  }
}

async function retryFailed() {
  if (!state.job) return;
  const failed = Object.entries(state.job.results ?? {})
    .filter(([, result]) => ["error", "login"].includes(result.status))
    .map(([platform]) => platform);
  if (!failed.length) {
    showToast("Неудачных площадок нет.", "info");
    return;
  }
  try {
    const data = await api(`/api/jobs/${state.job.id}/retry`, {
      method: "POST",
      body: JSON.stringify({ platforms: failed }),
    });
    showToast("Повторяем публикацию…", "info");
    showProgress(data.jobId);
  } catch (error) {
    showToast(error.message, "error");
  }
}

function resetComposer() {
  $("#postText").value = "";
  updateCounter();
  clearFiles();
  $("#progressCard").classList.add("hidden");
  state.job = null;
  state.jobId = null;
  state.startedAt = null;
  setPublishBusy(false);
  $("#postText").focus();
  window.scrollTo({ top: 0, behavior: "smooth" });
}

async function copyText() {
  const text = $("#postText").value;
  if (!text) {
    showToast("Текст пуст.", "error");
    return;
  }
  try {
    await navigator.clipboard.writeText(text);
    showToast("Текст скопирован в буфер обмена.", "success");
  } catch {
    const textarea = $("#postText");
    textarea.focus();
    textarea.select();
    try {
      document.execCommand("copy");
      showToast("Текст скопирован.", "success");
    } catch {
      showToast("Не удалось скопировать текст. Выделите его вручную.", "error");
    }
  }
}

function loginSteps(platform) {
  const common = [
    "Откроется отдельное окно браузера.",
    "Войдите в аккаунт, который управляет сообществом.",
    "Если появится капча или код подтверждения — пройдите его.",
    "Вернитесь в это окно: статус обновится автоматически.",
  ];
  if (platform === "vk") {
    return [
      "Откроется страница входа ВКонтакте.",
      "Войдите в аккаунт администратора сообщества.",
      "Если VK попросит подтверждение — пройдите его.",
      "Вернитесь сюда, вход сохранится.",
    ];
  }
  if (platform === "ok") {
    return [
      "Откроется сайт Одноклассников.",
      "Войдите в аккаунт, у которого есть право публиковать в группе.",
      "Подтвердите вход, если потребуется.",
      "Вернитесь сюда, вход сохранится.",
    ];
  }
  if (platform === "max") {
    return [
      "Откроется web.max.ru.",
      "Войдите по номеру телефона или QR-коду.",
      "Откройте нужный канал, чтобы он появился в списке чатов.",
      "Вернитесь сюда, вход сохранится.",
    ];
  }
  return [
    "Откроется страница входа Яндекса.",
    "Войдите в Яндекс ID, к которому привязан канал.",
    "Подтвердите вход, если Яндекс попросит.",
    "Вернитесь сюда, вход сохранится.",
  ];
}

function setLoginStatus(kind, text) {
  const box = $("#loginStatus");
  box.classList.remove("checking", "connected", "error");
  box.classList.add(kind === "connected" ? "connected" : kind === "error" ? "error" : "checking");
  const icon = $("#loginStatus .status-icon");
  if (kind === "connected") {
    if (icon) icon.innerHTML = '<span class="check">✓</span>';
  } else if (kind === "error") {
    if (icon) icon.textContent = "!";
  } else if (icon) {
    icon.innerHTML = '<span class="spinner"></span>';
  }
  $("#loginStatusText").textContent = text;
}

function closeLogin() {
  const platform = state.login?.platform;
  if (state.login?.timer) clearTimeout(state.login.timer);
  state.login = null;
  $("#loginOverlay").classList.add("hidden");
  // Закрываем окно браузера, открытое для входа.
  if (platform) {
    api(`/api/login/${platform}/close`, { method: "POST" }).catch(() => {});
  }
}

async function startLogin(platform) {
  if (!state.config) return;
  if (state.login?.timer) clearTimeout(state.login.timer);
  const switching = statusOf(platform).state === "connected";
  state.login = {
    platform,
    switching,
    timer: null,
    deadline: Date.now() + 5 * 60 * 1000,
    polling: false,
  };

  const meta = platformMeta(platform);
  $("#loginOverlay").classList.remove("hidden");
  $("#loginOverlay").classList.add("centered");
  $("#loginBadge").className = `platform-badge ${meta.badgeClass}`;
  $("#loginBadge").textContent = meta.short;
  $("#loginTitle").textContent = switching ? `Смена аккаунта: ${meta.name}` : `Вход: ${meta.name}`;
  $("#loginSub").textContent = switching
    ? "Смените аккаунт в открытом окне браузера, затем закройте его."
    : "Войдите в открывшемся окне браузера.";
  $("#loginSteps").innerHTML = loginSteps(platform)
    .map((step) => `<li>${esc(step)}</li>`)
    .join("");
  setLoginStatus("checking", "Открываем окно браузера…");

  try {
    await api(`/api/login/${platform}`, {
      method: "POST",
      body: JSON.stringify({ switching }),
    });
    setLoginStatus(
      "checking",
      switching
        ? "Браузер открыт. Смените аккаунт и закройте окно браузера."
        : "Ожидаем вход. Окно браузера уже открыто.",
    );
    pollLogin();
  } catch (error) {
    setLoginStatus("error", `Не удалось открыть окно: ${error.message}`);
  }
}

async function pollLogin() {
  const session = state.login;
  if (!session) return;
  const { platform } = session;

  if (Date.now() > session.deadline) {
    setLoginStatus("error", "Время ожидания истекло. Нажмите «Проверить снова» или закройте окно.");
    return;
  }

  session.polling = true;
  try {
    const result = await api(`/api/login/${platform}/status`);
    if (!state.login || state.login.platform !== platform) return;

    if (result.state === "connected") {
      if (session.timer) clearTimeout(session.timer);
      session.timer = null;
      setLoginStatus("connected", "Вход выполнен. Вход сохранится для следующих публикаций.");
      state.statuses[platform] = {
        state: "connected",
        message: result.message ?? "",
        checkedAt: result.checkedAt ?? new Date().toISOString(),
      };
      renderPlatformList();
      updateSettingsStatuses();
      showToast(`Вход в ${platformMeta(platform).name} выполнен.`, "success");
      setTimeout(() => {
        if (state.login?.platform === platform) closeLogin();
      }, 1700);
      return;
    }

    if (result.state === "needs_login") {
      setLoginStatus("checking", result.message || "Продолжите вход в открывшемся окне.");
    } else {
      setLoginStatus("checking", result.message || "Проверяем вход…");
    }
    session.timer = setTimeout(pollLogin, 2000);
  } catch (error) {
    setLoginStatus("error", `Не удалось проверить вход: ${error.message}`);
    session.timer = setTimeout(pollLogin, 5000);
  } finally {
    if (state.login) state.login.polling = false;
  }
}

async function openHistory() {
  $("#historyOverlay").classList.remove("hidden");
  await loadHistory();
}

async function loadHistory() {
  if (state.historyLoading) return;
  state.historyLoading = true;
  const container = $("#historyList");
  container.innerHTML = '<div class="empty-state"><span class="spinner"></span> Загружаем историю…</div>';
  try {
    const data = await api("/api/history?limit=40");
    renderHistory(data.items ?? []);
  } catch (error) {
    container.innerHTML = `<div class="empty-state">Не удалось загрузить историю: ${esc(error.message)}</div>`;
  } finally {
    state.historyLoading = false;
  }
}

function resultChip(platform, result) {
  const meta = platformMeta(platform);
  const status = result?.status ?? "pending";
  const cls = status === "success" ? "success" : status === "login" ? "login" : status === "error" ? "error" : "";
  const symbol = status === "success" ? "✓" : status === "login" ? "!" : status === "error" ? "×" : "·";
  return `<span class="history-platform ${cls}" title="${esc(result?.message ?? "")}">${symbol} ${esc(meta.short)}</span>`;
}

function renderHistory(items) {
  const container = $("#historyList");
  if (!items.length) {
    container.innerHTML =
      '<div class="empty-state">Пока нет публикаций.<br />Напишите первый пост и нажмите «Опубликовать».</div>';
    return;
  }

  container.innerHTML = items
    .map((item) => {
      const results = item.results ?? {};
      const failed = (item.platforms ?? []).filter((platform) =>
        ["error", "login"].includes(results[platform]?.status),
      );
      const chips = (item.platforms ?? [])
        .map((platform) => resultChip(platform, results[platform]))
        .join("");
      const statusClass = item.status ?? "running";
      const statusLabel = HISTORY_LABELS[statusClass] ?? statusClass;
      const retryButton = failed.length
        ? `<button class="btn tiny secondary" type="button" data-history-retry="${item.id}" data-platforms="${esc(
            failed.join(","),
          )}">Повторить неудачные</button>`
        : "";
      return `
        <article class="history-item">
          <div class="history-top">
            <time datetime="${esc(item.createdAt)}">${esc(formatDate(item.createdAt))}</time>
            <span class="history-status ${esc(statusClass)}">${esc(statusLabel)}</span>
          </div>
          <p class="history-text">${esc(item.text || "Без текста")}</p>
          <div class="history-platforms">${chips}</div>
          <details class="history-details" data-history-item="${item.id}">
            <summary>Подробнее</summary>
            <div class="history-detail-body" data-history-detail="${item.id}">Загрузка…</div>
          </details>
          <div class="history-actions">${retryButton}</div>
        </article>`;
    })
    .join("");

  for (const details of container.querySelectorAll("details.history-details")) {
    details.addEventListener("toggle", () => {
      if (details.open) loadHistoryDetail(details.dataset.historyItem, details);
    });
  }

  container.querySelectorAll("[data-history-retry]").forEach((button) => {
    button.addEventListener("click", () => {
      const platforms = button.dataset.platforms.split(",").filter(Boolean);
      retryFromHistory(button.dataset.historyRetry, platforms);
    });
  });
}

async function loadHistoryDetail(id, details) {
  const body = details.querySelector("[data-history-detail]");
  if (!body || body.dataset.loaded === "1") return;
  body.dataset.loaded = "1";
  try {
    const item = await api(`/api/history/${id}`);
    const results = item.results ?? {};
    const resultRows = (item.platforms ?? [])
      .map((platform) => {
        const result = results[platform] ?? {};
        const meta = platformMeta(platform);
        const link = result.url
          ? ` <a href="${esc(result.url)}" target="_blank" rel="noopener">открыть</a>`
          : result.editUrl
            ? ` <a href="${esc(result.editUrl)}" target="_blank" rel="noopener">черновик</a>`
            : "";
        return `<div class="history-result"><strong>${esc(meta.name)}:</strong> ${esc(
          result.message || RESULT_LABELS[result.status] || "—",
        )}${link}</div>`;
      })
      .join("");
    const mediaList = Array.isArray(item.media)
      ? item.media
      : (item.images ?? []).map((image) => ({ ...image, kind: "image" }));
    const media = mediaList
      .map((entry) => {
        if (entry.kind === "video") {
          return `<a class="history-video" href="${esc(entry.url)}" target="_blank" rel="noopener" title="${esc(
            entry.name,
          )}"><video src="${esc(entry.url)}#t=0.1" muted playsinline preload="metadata"></video><span aria-hidden="true">▶</span></a>`;
        }
        return `<a href="${esc(entry.url)}" target="_blank" rel="noopener"><img src="${esc(
          entry.url,
        )}" alt="${esc(entry.name)}" /></a>`;
      })
      .join("");
    body.innerHTML = `
      <p class="history-full-text">${esc(item.text || "Без текста")}</p>
      ${media ? `<div class="history-images">${media}</div>` : ""}
      <div class="history-results">${resultRows}</div>`;
  } catch (error) {
    body.textContent = `Не удалось загрузить подробности: ${error.message}`;
  }
}

async function retryFromHistory(id, platforms) {
  try {
    const data = await api(`/api/jobs/${id}/retry`, {
      method: "POST",
      body: JSON.stringify({ platforms }),
    });
    $("#historyOverlay").classList.add("hidden");
    showToast("Повторяем публикацию…", "info");
    showProgress(data.jobId);
  } catch (error) {
    showToast(error.message, "error");
  }
}

function bindGlobal() {
  $("#settingsBtn").addEventListener("click", openSettings);
  $("#onboardingSetup").addEventListener("click", openSettings);
  $("#saveSettingsBtn").addEventListener("click", saveSettings);

  $("#updateDismiss").addEventListener("click", () => {
    const latest = state.update?.latest;
    if (latest) localStorage.setItem(updateStorageKey(latest), "1");
    $("#updateBanner").classList.add("hidden");
  });

  $("#checkUpdateBtn").addEventListener("click", async () => {
    const button = $("#checkUpdateBtn");
    button.disabled = true;
    button.textContent = "Проверяем…";
    const info = await checkUpdate(true);
    button.disabled = false;
    button.textContent = "Проверить обновления";
    if (info && !info.error) {
      showToast(
        info.updateAvailable
          ? `Доступна версия ${info.latest}. Перезапустите программу.`
          : "Установлена последняя версия.",
        info.updateAvailable ? "info" : "success",
      );
    }
  });

  $("#openDataBtn").addEventListener("click", async () => {
    try {
      await api("/api/open-data-folder", { method: "POST" });
    } catch (error) {
      showToast(error.message, "error");
    }
  });

  $("#clearSessionsBtn").addEventListener("click", clearAllSessions);

  $("#historyBtn").addEventListener("click", openHistory);
  $("#refreshHistoryBtn").addEventListener("click", loadHistory);

  $("#publishBtn").addEventListener("click", publish);
  $("#retryBtn").addEventListener("click", retryFailed);
  $("#newPostBtn").addEventListener("click", resetComposer);
  $("#copyTextBtn").addEventListener("click", copyText);

  $("#loginCloseBtn").addEventListener("click", closeLogin);
  $("#loginCheckBtn").addEventListener("click", () => {
    if (!state.login) return;
    setLoginStatus("checking", "Проверяем вход…");
    if (state.login.timer) clearTimeout(state.login.timer);
    pollLogin();
  });

  document.addEventListener("click", (event) => {
    const close = event.target.closest("[data-close]");
    if (!close) return;
    if (close.dataset.close === "settings") closeSettings();
    if (close.dataset.close === "history") $("#historyOverlay").classList.add("hidden");
  });

  $("#settingsOverlay").addEventListener("click", (event) => {
    if (event.target === $("#settingsOverlay")) closeSettings();
  });
  $("#historyOverlay").addEventListener("click", (event) => {
    if (event.target === $("#historyOverlay")) {
      $("#historyOverlay").classList.add("hidden");
    }
  });
  $("#loginOverlay").addEventListener("click", (event) => {
    if (event.target === $("#loginOverlay")) closeLogin();
  });

  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape") {
      if (!$("#loginOverlay").classList.contains("hidden")) {
        closeLogin();
        return;
      }
      if (!$("#settingsOverlay").classList.contains("hidden")) {
        closeSettings();
        return;
      }
      if (!$("#historyOverlay").classList.contains("hidden")) {
        $("#historyOverlay").classList.add("hidden");
      }
    }
    if ((event.ctrlKey || event.metaKey) && event.key === "Enter") {
      event.preventDefault();
      publish();
    }
  });

  window.addEventListener("beforeunload", (event) => {
    if (state.job?.status === "running") {
      event.preventDefault();
      event.returnValue = "";
    }
  });
}

async function init() {
  try {
    const config = await api("/api/config");
    state.config = config;
    state.statuses = config.statuses ?? {};

    let saved = null;
    try {
      saved = JSON.parse(localStorage.getItem("publisher-selected") ?? "null");
    } catch {
      saved = null;
    }
    const valid = PLATFORM_ORDER.filter((id) => state.config.platforms[id]);
    if (Array.isArray(saved)) {
      state.selected = new Set(saved.filter((id) => valid.includes(id)));
    }
    if (!state.selected.size) {
      state.selected = new Set(defaultSelected());
    }

    bindComposer();
    bindPlatformList();
    bindSettings();
    bindGlobal();

    renderPlatformList();
    renderSettings();
    $("#appVersion").textContent = config.version ?? "";
    updateCounter();
    updateDemoUI();
    updateOnboarding();
    saveSelected();
    void checkUpdate();
  } catch (error) {
    console.error(error);
    showToast(`Не удалось загрузить настройки: ${error.message}`, "error");
  }
}

init();
