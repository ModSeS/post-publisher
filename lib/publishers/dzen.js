const fs = require("node:fs");
const path = require("node:path");
const { imageSize } = require("image-size");
const { USER_AGENT } = require("../browser");
const {
  LoginRequiredError,
  PublishError,
  normalize,
} = require("./base");

const DZEN = "https://dzen.ru";
const STUDIO_CREATE_URL = `${DZEN}/profile/editor/create`;
const CSRF_URL = `${DZEN}/media-api/csrf-token`;
const LINK_RE = /https?:\/\/[^\s<>"'«»]+/g;
const DEFAULT_BRIEF_RATIO = "ratio-4x3";
const PUBLICATION_CHECK_MESSAGE = "Пожалуйста, дождитесь проверки канала.";
const LOGIN_REQUIRED_MESSAGE =
  "Дзен просит войти. Нажмите «Войти» рядом с площадкой и повторите публикацию.";
const SESSION_EXPIRED_MESSAGE =
  "Сессия Дзена истекла. Нажмите «Войти» рядом с площадкой и повторите публикацию.";
const CAPTCHA_LOGIN_MESSAGE =
  "Дзен не подтвердил вход: запрошена проверка «Я не робот». Нажмите «Войти», пройдите проверку в браузере и повторите публикацию.";

const CHECK_LOGIN_TTL = 3000;
let loginCheck = { at: 0, result: null };

function cleanUrl(rawUrl) {
  let url = rawUrl;
  for (;;) {
    if (/[.,;:!?]$/.test(url)) {
      url = url.slice(0, -1);
      continue;
    }
    const last = url.at(-1);
    if (last && ")]}".includes(last)) {
      const open = { ")": "(", "]": "[", "}": "{" }[last];
      const opens = url.split(open).length - 1;
      const closes = url.split(last).length - 1;
      if (closes > opens) {
        url = url.slice(0, -1);
        continue;
      }
    }
    break;
  }
  return url;
}

function codePointLength(value) {
  return [...value].length;
}

function parseBlocks(text) {
  return String(text ?? "")
    .replace(/\r\n/g, "\n")
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => {
      const prefixes = [
        [/^###\s+/, "header-three"],
        [/^##\s+/, "header-two"],
        [/^[-*]\s+/, "unordered-list-item"],
        [/^\d+[.)]\s+/, "ordered-list-item"],
        [/^>\s+/, "blockquote"],
      ];
      const prefix = prefixes.find(([regex]) => regex.test(line));
      if (prefix) {
        return { type: prefix[1], text: line.replace(prefix[0], "") };
      }
      return { type: "unstyled", text: line };
    });
}

function buildDraft(text) {
  const items = parseBlocks(text);
  const entityMap = {};
  let entityIndex = 0;

  const blocks = items.map((item, index) => {
    const entityRanges = [];
    for (const match of item.text.matchAll(LINK_RE)) {
      const url = cleanUrl(match[0]);
      entityMap[entityIndex] = {
        type: "LINK",
        mutability: "MUTABLE",
        data: { url },
      };
      entityRanges.push({
        offset: codePointLength(item.text.slice(0, match.index)),
        length: codePointLength(url),
        key: entityIndex,
      });
      entityIndex += 1;
    }
    return {
      key: `k${index}`,
      text: item.text,
      type: item.type,
      depth: 0,
      inlineStyleRanges: [],
      entityRanges,
      data: {},
    };
  });

  return {
    raw: { blocks, entityMap },
    snippet: items
      .filter((item) => item.type === "unstyled")
      .map((item) => item.text)
      .slice(0, 3)
      .join("\n")
      .slice(0, 300),
  };
}

function channelSlug(targetUrl) {
  const raw = String(targetUrl ?? "").trim();
  if (!raw) {
    throw new PublishError(
      "Укажите ссылку на канал Дзена в настройках, например https://dzen.ru/channel",
    );
  }

  let value = raw;
  if (!/^https?:\/\//i.test(value) && /^(www\.)?dzen\.ru(\/|$)/i.test(value)) {
    value = `https://${value}`;
  }

  if (/^https?:\/\//i.test(value)) {
    let url;
    try {
      url = new URL(value);
    } catch {
      throw new PublishError(
        "Не удалось разобрать ссылку на Дзен. Нужен адрес вида https://dzen.ru/название.",
      );
    }
    if (!/(^|\.)dzen\.ru$/i.test(url.hostname)) {
      throw new PublishError(
        "Ссылка должна вести на dzen.ru, например https://dzen.ru/название.",
      );
    }
    value = url.pathname;
  }

  const parts = value.split("/").filter(Boolean).map(decodeURIComponent);
  if (parts[0] === "profile" && parts[1] === "editor") {
    return parts.slice(2).join("/");
  }
  if (parts[0] === "id" && parts[1]) return `id/${parts[1]}`;
  if (parts.length === 1) return parts[0];
  return parts[0] ?? "";
}

function studioUrl(slug) {
  const encoded = String(slug)
    .split("/")
    .filter(Boolean)
    .map(encodeURIComponent)
    .join("/");
  return `${DZEN}/profile/editor/${encoded}`;
}

function headers(extra = {}) {
  return {
    "User-Agent": USER_AGENT,
    "Accept-Language": "ru-RU,ru;q=0.9,en-US;q=0.8,en;q=0.7",
    Accept: "application/json, text/plain, */*",
    ...extra,
  };
}

// Возвращает тип страницы входа по URL: "vk" (VK ID / login.vk.com),
// "yandex" (паспорт/SSO/OAuth Яндекса), "dzen" (страница логина Дзена),
// "captcha" (капча/проверка «Я не робот») или "".
function dzenLoginKind(url) {
  let parsed;
  try {
    parsed = new URL(String(url ?? ""));
  } catch {
    return "";
  }
  const host = parsed.hostname.toLowerCase();
  const pathname = parsed.pathname.toLowerCase();
  if (/(^|\.)login\.vk\.(?:com|ru)$/.test(host)) return "vk";
  if (/(^|\.)id\.vk\.(?:com|ru)$/.test(host)) return "vk";
  if (/(^|\.)(?:passport|oauth)\.yandex\.[a-z.]+$/.test(host)) return "yandex";
  if (/(^|\.)captcha\.yandex\.[a-z.]+$/.test(host) || host.includes("smartcaptcha")) return "captcha";
  if (/(^|\.)dzen\.ru$/.test(host) && /^\/(?:login|media\/zen\/login|auth)(?:\/|$)/.test(pathname)) {
    return "dzen";
  }
  if (/showcaptcha|\/captcha(?:\/|$)/.test(pathname)) return "captcha";
  return "";
}

function isDzenCaptchaHtml(html = "", url = "") {
  if (dzenLoginKind(url) === "captcha") return true;
  const text = String(html ?? "");
  if (!text) return false;
  const head = text.slice(0, 250000);
  if (/<title[^>]*>[^<]*(?:Вы не робот|не робот|подтвердите, что вы человек|captcha)/i.test(head)) {
    return true;
  }
  if (/captcha_smart|smartcaptcha|smart-captcha|class=["'][^"']*SmartCaptcha/i.test(head)) {
    return true;
  }
  if (/<form[^>]+action=["'][^"']*(?:showcaptcha|captcha)/i.test(head)) return true;
  return false;
}

function normalizeQuotes(value) {
  return String(value ?? "").replace(/\\"/g, '"');
}

function isPublisherIdLike(value) {
  const id = String(value ?? "").trim();
  if (!id || /^(?:null|undefined|false|true|nan)$/i.test(id)) return false;
  return /^[A-Za-z0-9_-]{2,64}$/.test(id);
}

function extractJsonObjectAt(text, startIndex) {
  let depth = 0;
  let inString = false;
  let escaped = false;
  const limit = Math.min(text.length, startIndex + 250000);
  for (let i = startIndex; i < limit; i += 1) {
    const ch = text[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === "{") depth += 1;
    else if (ch === "}") {
      depth -= 1;
      if (depth === 0) return text.slice(startIndex, i + 1);
    }
  }
  return "";
}

function extractPublisherId(html) {
  const text = normalizeQuotes(html);
  if (!text) return "";

  // Предпочитаем объект активного канала: "publisher": {"id": "...", ...}.
  // Он может содержать вложенные объекты (logo, privateData), поэтому ищем
  // парную закрывающую скобку и пробуем разобрать как JSON.
  const objectRe = /"publisher"\s*:\s*\{/g;
  let objectMatch;
  let checked = 0;
  while ((objectMatch = objectRe.exec(text)) && checked < 20) {
    const braceAt = objectMatch.index + objectMatch[0].lastIndexOf("{");
    const rawObject = extractJsonObjectAt(text, braceAt);
    if (!rawObject) continue;
    checked += 1;
    try {
      const parsed = JSON.parse(rawObject);
      if (parsed && typeof parsed.id === "string" && isPublisherIdLike(parsed.id)) return parsed.id;
      if (parsed && typeof parsed.id === "number" && Number.isFinite(parsed.id)) return String(parsed.id);
      if (parsed && typeof parsed.publisherId === "string" && isPublisherIdLike(parsed.publisherId)) {
        return parsed.publisherId;
      }
    } catch {
      // не JSON — попробуем regex-фолбэки ниже
    }
  }

  const nested = text.match(/"publisher"\s*:\s*\{[^{}]{0,1200}?"id"\s*:\s*"([^"\\]{2,64})"/);
  if (nested && isPublisherIdLike(nested[1])) return nested[1];

  const nestedNumeric = text.match(/"publisher"\s*:\s*\{[^{}]{0,1200}?"id"\s*:\s*(\d{2,30})/);
  if (nestedNumeric) return nestedNumeric[1];

  const direct = text.match(/"publisherId"\s*:\s*"([^"\\]{2,64})"/);
  if (direct && isPublisherIdLike(direct[1])) return direct[1];

  const numeric = text.match(/"publisherId"\s*:\s*(\d{2,30})/);
  if (numeric) return numeric[1];

  return "";
}

function studioHtmlLooksLoggedIn(html = "") {
  const text = String(html ?? "");
  if (!text) return false;
  if (isDzenCaptchaHtml(text)) return false;
  const norm = normalizeQuotes(text);
  if (extractPublisherId(norm)) return true;
  if (/"accessData"\s*:\s*\{[^{}]{0,600}?"(?:canWrite|canRead)"\s*:\s*true/.test(norm)) return true;
  if (/"isAuthorized"\s*:\s*true/.test(norm)) return true;
  if (/"profile"\s*:\s*\{[^{}]{0,800}?"publisher"\s*:/.test(norm) && /"user"\s*:/.test(norm)) {
    return true;
  }
  return false;
}

function publisherIdFromUrl(url) {
  try {
    const parsed = new URL(String(url ?? ""));
    const match = parsed.pathname.match(/^\/profile\/editor\/id\/([^/?#]+)/);
    if (!match) return "";
    const id = decodeURIComponent(match[1]);
    return isPublisherIdLike(id) ? id : "";
  } catch {
    return "";
  }
}

function classifyStudioPage({ status = 200, url = "", html = "" } = {}) {
  const text = String(html ?? "");
  const finalUrl = String(url ?? "");
  const loginKind = dzenLoginKind(finalUrl);
  if (loginKind === "captcha") return { state: "captcha", url: finalUrl };
  if (loginKind) return { state: "needs_login", reason: loginKind, url: finalUrl };
  if (status >= 300 && status < 400) return { state: "redirect", status, url: finalUrl };
  if (isDzenCaptchaHtml(text, finalUrl)) return { state: "captcha", url: finalUrl };
  if (studioHtmlLooksLoggedIn(text)) {
    return { state: "studio", publisherId: extractPublisherId(text), url: finalUrl };
  }

  let hostname = "";
  let pathname = "/";
  try {
    const parsed = new URL(finalUrl);
    hostname = parsed.hostname.toLowerCase();
    pathname = parsed.pathname;
  } catch {
    // некорректный URL — ниже вернём public
  }
  const onDzen = /(^|\.)dzen\.ru$/i.test(hostname);
  const onStudioPath = onDzen && /^\/profile\/editor(?:\/|$)/.test(pathname);
  if (!onStudioPath) return { state: "public", url: finalUrl };
  if (status >= 500) return { state: "error", status, url: finalUrl };
  if (/passportLinks|login-button|Войти/i.test(text)) {
    return { state: "needs_login", reason: "markers", url: finalUrl };
  }
  return { state: "unknown", status, url: finalUrl };
}

// Проверка входа: доверяем только реально открывшейся Студии Дзена
// (SSR-данные с publisherId/доступом). Куки, редиректы на login.vk.com/id.vk.com,
// passport.yandex/sso.passport и капча означают, что вход не подтверждён.
async function checkLogin(context, { fresh = false } = {}) {
  if (!context) {
    return { state: "unknown", message: "Браузер не запущен." };
  }
  const now = Date.now();
  if (!fresh && loginCheck.result && now - loginCheck.at < CHECK_LOGIN_TTL) {
    return loginCheck.result;
  }

  let result;
  try {
    const response = await context.request.get(STUDIO_CREATE_URL, {
      headers: headers({ Accept: "text/html,application/xhtml+xml" }),
      maxRedirects: 10,
      timeout: 30000,
    });
    const status = response.status();
    const finalUrl = response.url();
    const html = await response.text().catch(() => "");
    const page = classifyStudioPage({ status, url: finalUrl, html });
    if (page.state === "studio") {
      result = { state: "connected", message: "Вход в Дзен выполнен." };
    } else if (page.state === "needs_login") {
      result = { state: "needs_login", message: "Нужно войти в Дзен." };
    } else if (page.state === "captcha") {
      result = { state: "needs_login", message: CAPTCHA_LOGIN_MESSAGE };
    } else {
      result = { state: "unknown", message: "Не удалось подтвердить вход в Дзен." };
    }
  } catch (error) {
    if (error instanceof LoginRequiredError) {
      result = { state: "needs_login", message: error.message };
    } else {
      result = { state: "unknown", message: normalize(error.message).slice(0, 200) };
    }
  }
  loginCheck = { at: Date.now(), result };
  return result;
}

async function getStudio(context, slug) {
  const response = await context.request.get(studioUrl(slug), {
    headers: headers({ Accept: "text/html,application/xhtml+xml" }),
    maxRedirects: 10,
    timeout: 60000,
  });
  const status = response.status();
  const finalUrl = response.url();
  const html = await response.text().catch(() => "");
  const page = classifyStudioPage({ status, url: finalUrl, html });

  if (page.state === "studio") {
    const fromSlug = /^id\/([^/?#]+)$/.exec(String(slug ?? ""))?.[1] ?? "";
    const publisherId = page.publisherId || publisherIdFromUrl(finalUrl) || (isPublisherIdLike(fromSlug) ? fromSlug : "");
    if (!publisherId) {
      throw new PublishError(
        `Не удалось определить идентификатор канала «${slug}» в Студии Дзена.`,
        { status, url: finalUrl },
      );
    }
    return { publisherId, html, url: finalUrl };
  }

  if (page.state === "captcha") {
    const error = new LoginRequiredError(CAPTCHA_LOGIN_MESSAGE);
    error.details = { status, url: finalUrl };
    throw error;
  }

  if (page.state === "needs_login") {
    const error = new LoginRequiredError(LOGIN_REQUIRED_MESSAGE);
    error.details = { status, url: finalUrl };
    throw error;
  }

  if (page.state === "public") {
    // Публичная страница вместо Студии: либо нет входа, либо ссылка ведёт
    // на чужой/недоступный канал. Уточняем состояние сессии.
    const probe = await checkLogin(context, { fresh: true }).catch(() => null);
    if (probe?.state !== "connected") {
      const error = new LoginRequiredError(LOGIN_REQUIRED_MESSAGE);
      error.details = { status, url: finalUrl };
      throw error;
    }
    throw new PublishError(
      `Не удалось открыть студию канала «${slug}». Проверьте ссылку на канал и права доступа.`,
      { status, url: finalUrl, html: html.slice(0, 500) },
    );
  }

  if (page.state === "redirect") {
    throw new PublishError(
      "Студия Дзена перенаправила на другую страницу. Проверьте ссылку на канал.",
      { status, url: finalUrl },
    );
  }

  if (page.state === "error") {
    throw new PublishError(
      `Студия Дзена временно недоступна (код ${page.status ?? status}). Попробуйте позже.`,
      { status, url: finalUrl },
    );
  }

  throw new PublishError(
    `Не удалось открыть студию канала «${slug}». Проверьте ссылку на канал и права доступа.`,
    { status, url: finalUrl, html: html.slice(0, 500) },
  );
}

function extractCaptchaLink(data) {
  if (!data || typeof data !== "object") return "";
  const direct = data.captchaLink ?? data.result?.captchaLink;
  if (typeof direct === "string" && direct) return direct;
  const nested = data.errorData?.captchaLink;
  if (typeof nested === "string" && nested) return nested;
  const errors = Array.isArray(data.errors) ? data.errors : [];
  for (const item of errors) {
    if (item && typeof item === "object" && typeof item.captchaLink === "string" && item.captchaLink) {
      return item.captchaLink;
    }
  }
  return "";
}

function parseDzenError(status, data, rawText = "", context = "") {
  const errors = Array.isArray(data?.errors)
    ? data.errors.filter((item) => item && typeof item === "object")
    : [];
  const first = errors[0] ?? null;
  const type = String(first?.type ?? data?.type ?? "");
  const rawMessage = first?.message ?? data?.message ?? data?.error?.message ?? data?.error_msg ?? "";
  let message = String(rawMessage ?? "").trim();
  const captchaLink = extractCaptchaLink(data);
  const textLower = String(rawText ?? "").toLowerCase();
  const csrfInvalid =
    /invalid[-_]?csrf[-_]?token/i.test(type) || textLower.includes("invalid-csrf-token-error");

  const details = {
    status,
    type,
    errors,
    errorData: data?.errorData ?? null,
    captchaLink,
    body: String(data ? JSON.stringify(data) : rawText).slice(0, 800),
    ...(context ? { context } : {}),
    ...(csrfInvalid ? { csrfInvalid: true } : {}),
  };

  if (type === "captcha-required-error" || type === "invalid-captcha-error") {
    if (!message) message = "Дзен просит пройти проверку «Я не робот».";
    const error = new PublishError(`Дзен: ${message.slice(0, 300)}`, details);
    error.code = "CAPTCHA";
    return error;
  }

  if (type === "publications-count-check-error") {
    return new PublishError(`Дзен: ${PUBLICATION_CHECK_MESSAGE}`, details);
  }

  if (csrfInvalid) {
    const error = new PublishError(
      `Дзен: ${(message || "недействительный CSRF-токен, запрос будет повторён").slice(0, 300)}`,
      details,
    );
    error.code = "CSRF_INVALID";
    return error;
  }

  if (
    status === 401 ||
    /unauthori[sz]ed|auth[-_]?required|login[-_]?required|session[-_]?expired/i.test(type)
  ) {
    return new LoginRequiredError(SESSION_EXPIRED_MESSAGE);
  }

  if (!message) message = `Дзен отклонил запрос (${status}).`;
  return new PublishError(`Дзен: ${String(message).slice(0, 300)}`, details);
}

async function getCsrf(context) {
  const response = await context.request.get(CSRF_URL, {
    headers: headers(),
    maxRedirects: 5,
    timeout: 30000,
  });
  const status = response.status();
  const finalUrl = response.url();
  const kind = dzenLoginKind(finalUrl);
  if (kind === "captcha") {
    const error = new LoginRequiredError(CAPTCHA_LOGIN_MESSAGE);
    error.details = { status, url: finalUrl };
    throw error;
  }
  if (kind) {
    const error = new LoginRequiredError(SESSION_EXPIRED_MESSAGE);
    error.details = { status, url: finalUrl };
    throw error;
  }
  const text = await response.text().catch(() => "");
  let data = null;
  try {
    data = JSON.parse(text);
  } catch {
    data = null;
  }
  const token = data?.result ?? data?.token ?? data?.csrfToken;
  if (typeof token === "string" && token) return token;
  if (isDzenCaptchaHtml(text, finalUrl)) {
    const error = new LoginRequiredError(CAPTCHA_LOGIN_MESSAGE);
    error.details = { status, url: finalUrl };
    throw error;
  }
  if (!response.ok()) {
    throw new PublishError(`Дзен не выдал CSRF-токен (${status}).`, { status, url: finalUrl });
  }
  throw new PublishError("Дзен не выдал CSRF-токен для публикации.");
}

async function doApiRequest(context, pathName, options = {}) {
  const { method, csrf = "", json, multipart, timeout = 90000 } = options;
  const httpMethod = method ?? (json !== undefined || multipart ? "POST" : "GET");
  const requestHeaders = headers({
    ...(csrf ? { "X-Csrf-Token": csrf } : {}),
    ...(json !== undefined ? { "Content-Type": "application/json", Accept: "application/json" } : {}),
  });

  const response = await context.request.fetch(`${DZEN}${pathName}`, {
    method: httpMethod,
    headers: requestHeaders,
    data: json !== undefined ? JSON.stringify({ ...json, fp: "" }) : undefined,
    multipart,
    maxRedirects: 5,
    timeout,
  });

  const status = response.status();
  const finalUrl = response.url();
  const loginKind = dzenLoginKind(finalUrl);
  if (loginKind === "captcha") {
    const error = new LoginRequiredError(CAPTCHA_LOGIN_MESSAGE);
    error.details = { status, url: finalUrl, path: pathName };
    throw error;
  }
  if (loginKind) {
    const error = new LoginRequiredError(SESSION_EXPIRED_MESSAGE);
    error.details = { status, url: finalUrl, path: pathName };
    throw error;
  }

  const contentType = String(response.headers()["content-type"] ?? "");
  const rawText = await response.text().catch(() => "");
  let data = null;
  let parsed = false;
  if (rawText.trim()) {
    try {
      data = JSON.parse(rawText);
      parsed = true;
    } catch {
      parsed = false;
    }
  }

  if (
    parsed &&
    data &&
    typeof data === "object" &&
    Array.isArray(data.errors) &&
    data.errors.length
  ) {
    throw parseDzenError(status, data, rawText, pathName);
  }

  if (status < 200 || status >= 300) {
    if (
      !parsed &&
      /passport\.yandex|sso\.passport|login\.vk|id\.vk|Яндекс ID|Войти в Дзен/i.test(rawText)
    ) {
      throw new LoginRequiredError(SESSION_EXPIRED_MESSAGE);
    }
    if (parsed && data && typeof data === "object") {
      throw parseDzenError(status, data, rawText, pathName);
    }
    throw parseDzenError(status, null, rawText, pathName);
  }

  if (parsed) return data;
  if (contentType.includes("application/json") && rawText.trim()) {
    throw new PublishError(`Дзен вернул неожиданный ответ (${String(pathName).split("?")[0]}).`, {
      status,
      path: pathName,
      body: rawText.slice(0, 500),
    });
  }
  // 2xx без JSON-тела (в т.ч. пустой ответ publish) — успех.
  return null;
}

function createDzenSession(context) {
  const state = { csrf: "" };
  async function request(pathName, options = {}) {
    const retryCsrf = options.retryCsrf !== false;
    const run = () => doApiRequest(context, pathName, { ...options, csrf: state.csrf });
    try {
      return await run();
    } catch (error) {
      if (retryCsrf && error?.details?.csrfInvalid) {
        state.csrf = await getCsrf(context);
        return doApiRequest(context, pathName, {
          ...options,
          csrf: state.csrf,
          retryCsrf: false,
        });
      }
      throw error;
    }
  }
  return {
    state,
    async ensureCsrf() {
      if (!state.csrf) state.csrf = await getCsrf(context);
      return state.csrf;
    },
    request,
  };
}

async function deleteDraft(context, publisherId, publicationId, csrf) {
  await context.request
    .fetch(`${DZEN}/editor-api/v2/publisher/${publisherId}/publications/${publicationId}`, {
      method: "DELETE",
      headers: headers({
        ...(csrf ? { "X-Csrf-Token": csrf } : {}),
        "Content-Type": "application/json",
      }),
      data: "{}",
      maxRedirects: 5,
      timeout: 30000,
    })
    .catch(() => {});
}

function uploadMime(filePath) {
  const ext = path.extname(filePath).toLowerCase();
  return (
    {
      ".jpg": "image/jpeg",
      ".jpeg": "image/jpeg",
      ".png": "image/png",
      ".webp": "image/webp",
      ".gif": "image/gif",
    }[ext] ?? "application/octet-stream"
  );
}

function ratioFromDimensions(width, height) {
  const w = Number(width);
  const h = Number(height);
  if (!(w > 0 && h > 0)) return DEFAULT_BRIEF_RATIO;
  const candidates = [
    ["ratio-1x1", 1, 1],
    ["ratio-4x3", 4, 3],
    ["ratio-4x5", 4, 5],
    ["ratio-16x9", 16, 9],
  ];
  const aspect = w / h;
  let best = DEFAULT_BRIEF_RATIO;
  let bestScore = Infinity;
  for (const [type, rw, rh] of candidates) {
    const score = Math.abs(Math.log(aspect / (rw / rh)));
    if (score < bestScore) {
      bestScore = score;
      best = type;
    }
  }
  return best;
}

function ratioFrom(uploaded, filePath) {
  const sizes = uploaded?.sizes ?? {};
  const size = sizes.orig ?? sizes.scale_1200 ?? sizes.scale_960 ?? sizes.scale_600;
  let width = Number(size?.width ?? uploaded?.meta?.width ?? uploaded?.width ?? 0);
  let height = Number(size?.height ?? uploaded?.meta?.height ?? uploaded?.height ?? 0);

  if ((!width || !height) && filePath) {
    try {
      const local = imageSize(fs.readFileSync(filePath));
      width = local.width;
      height = local.height;
    } catch {
      // если не удалось прочитать размеры, возьмём 4:3 по умолчанию
    }
  }

  return ratioFromDimensions(width, height);
}

function extractPublicationId(data) {
  if (!data || typeof data !== "object") return "";
  const candidates = [
    data.id,
    data.publicationId,
    data.publication?.id,
    data.result?.id,
    data.result?.publicationId,
    data.result?.publication?.id,
    data.data?.id,
    data.data?.publicationId,
  ];
  for (const value of candidates) {
    if (typeof value === "string" && value.trim()) return value.trim();
    if (typeof value === "number" && Number.isFinite(value)) return String(value);
  }
  return "";
}

function buildBriefContentState({ draft, images = [] } = {}) {
  const uploads = Array.isArray(images) ? images : [];
  const items = uploads
    .filter((item) => item && item.id !== undefined && item.id !== null && String(item.id) !== "")
    .map((item) => ({ imageId: { id: item.id } }));
  const ratio =
    uploads.length && uploads[0]
      ? ratioFrom(uploads[0], uploads[0].localPath)
      : DEFAULT_BRIEF_RATIO;
  const content = draft?.raw ?? { blocks: [], entityMap: {} };
  return {
    gallery: { ratio, baseRatio: ratio, items },
    content: JSON.stringify(content),
  };
}

// Тело запросов update-publication-content / update-publication-content-and-publish.
// Повторяет формат R_ из Студии Дзена для короткого поста (brief):
//  - preview только {title, snippet} (без galleryPreviewImages);
//  - articleContent.contentState — JSON-строка с gallery/content;
//  - content внутри contentState — JSON-строка Draft.js-разметки.
function buildBriefPayload({ publicationId, draft, images = [] } = {}) {
  const safeDraft = draft ?? { raw: { blocks: [], entityMap: {} }, snippet: "" };
  const contentState = buildBriefContentState({ draft: safeDraft, images });
  return {
    id: publicationId,
    preview: {
      title: "",
      snippet: String(safeDraft.snippet ?? ""),
    },
    snippetFrozen: false,
    hasNativeAds: false,
    commentsFlagState: "on",
    delayedPublicationFlagState: "off",
    visibleComments: "subscribe-visible",
    visibilityType: "all",
    premiumTariffs: [],
    commentsPremiumTariffs: [],
    tagsInput: { tags: [], detectedTagsShown: false },
    articleContent: { contentState: JSON.stringify(contentState) },
    darkPost: false,
  };
}

async function publish({ context, text, media = [], targetUrl, jobId }) {
  const images = media.filter((item) => item.kind !== "video").map((item) => item.path);
  const videos = media.filter((item) => item.kind === "video").map((item) => item.path);
  const cleanText = String(text ?? "").trim();

  if (videos.length && !images.length && !cleanText) {
    throw new PublishError(
      "Дзен не принимает видео в коротких постах. Добавьте текст или фото для Дзена либо снимите эту площадку.",
    );
  }

  const warnings = videos.length
    ? ["Видео не отправлено в Дзен: короткие посты поддерживают только фото и текст."]
    : [];

  const slug = channelSlug(targetUrl);
  if (!slug) {
    throw new PublishError(
      "В ссылке на Дзен не найден канал. Укажите адрес вида https://dzen.ru/название.",
    );
  }

  let publisherId = "";
  let publicationId = "";
  let csrf = "";
  let session = null;
  const editUrl = () => `https://dzen.ru/profile/editor/id/${publisherId}?briefEditorPublicationId=${publicationId}`;

  try {
    try {
      const cookies = await context.cookies("https://dzen.ru");
      const sessionCookies = cookies.filter(
        (cookie) =>
          ["Session_id", "dzen_sess_id"].includes(cookie.name) &&
          String(cookie.value ?? "").trim(),
      );
      if (
        sessionCookies.length &&
        sessionCookies.every((cookie) => /^noauth:/i.test(String(cookie.value).trim()))
      ) {
        throw new LoginRequiredError(LOGIN_REQUIRED_MESSAGE);
      }
    } catch (error) {
      if (error instanceof LoginRequiredError) throw error;
    }

    const studio = await getStudio(context, slug);
    publisherId = studio.publisherId;

    session = createDzenSession(context);
    csrf = await session.ensureCsrf();

    const created = await session.request(
      `/editor-api/v2/add-publication?publisherId=${encodeURIComponent(publisherId)}`,
      {
        json: { title: "", publisherId, publicationType: "brief" },
      },
    );
    publicationId = extractPublicationId(created);
    if (!publicationId) {
      throw new PublishError("Дзен не вернул идентификатор черновика.");
    }

    const uploaded = [];
    for (const imagePath of images) {
      const buffer = fs.readFileSync(imagePath);
      const result = await session.request(
        `/editor-api/v2/add-image?publicationId=${encodeURIComponent(
          publicationId,
        )}&publisherId=${encodeURIComponent(publisherId)}`,
        {
          multipart: {
            image: {
              name: path.basename(imagePath),
              mimeType: uploadMime(imagePath),
              buffer,
            },
          },
        },
      );
      if (!result || result.id === undefined || result.id === null) {
        throw new PublishError("Дзен не вернул идентификатор загруженного изображения.");
      }
      uploaded.push({ ...result, localPath: imagePath });
    }

    csrf = session.state.csrf;
    const draft = buildDraft(text);
    const payload = buildBriefPayload({ publicationId, draft, images: uploaded });

    await session.request(
      `/editor-api/v2/update-publication-content?publisherId=${encodeURIComponent(publisherId)}`,
      { json: payload },
    );

    try {
      await session.request(
        `/editor-api/v2/update-publication-content-and-publish?publisherId=${encodeURIComponent(
          publisherId,
        )}`,
        { json: payload },
      );
    } catch (error) {
      if (error.code === "LOGIN_REQUIRED") throw error;
      if (error.code === "CAPTCHA") {
        throw new PublishError(
          `Дзен просит капчу. Черновик сохранён — откройте студию и опубликуйте вручную: ${editUrl()}`,
          {
            needsManual: true,
            editUrl: editUrl(),
            ...(error.details?.captchaLink ? { captchaLink: error.details.captchaLink } : {}),
          },
        );
      }
      throw new PublishError(
        `Дзен не опубликовал пост: ${error.message}. Черновик сохранён: ${editUrl()}`,
        { needsManual: true, editUrl: editUrl(), ...(error.details ?? {}) },
      );
    }

    return {
      url: `https://dzen.ru/media/id/${publisherId}/${publicationId}`,
      message: videos.length
        ? "Текст и фото опубликованы в Дзене без видео."
        : "Пост опубликован в Дзене.",
      warnings,
    };
  } catch (error) {
    if (error.code === "LOGIN_REQUIRED") throw error;
    csrf = session?.state?.csrf ?? csrf;
    if (publicationId && publisherId && csrf && !error.details?.needsManual) {
      await deleteDraft(context, publisherId, publicationId, csrf);
    }
    if (error instanceof PublishError) throw error;
    throw new PublishError(
      `Ошибка публикации в Дзене: ${error.message}`,
      { publicationId, publisherId },
    );
  }
}

module.exports = {
  publish,
  checkLogin,
  buildDraft,
  buildBriefPayload,
  buildBriefContentState,
  channelSlug,
  parseBlocks,
  dzenLoginKind,
  isDzenCaptchaHtml,
  extractPublisherId,
  studioHtmlLooksLoggedIn,
  classifyStudioPage,
  parseDzenError,
  extractPublicationId,
  ratioFromDimensions,
  DEFAULT_BRIEF_RATIO,
  PUBLICATION_CHECK_MESSAGE,
};
