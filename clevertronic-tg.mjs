#!/usr/bin/env node
import { chromium } from "playwright";
import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const START =
  "https://www.clevertronic.de/kaufen/handy-kaufen/apple/iphone-16-pro-max/auswahl/21872/apple-iphone-16-pro-max-256gb-titan-schwarz?t=1&ok=11&mfvi=46158";
const CONDITION_ID = "11";
const MAX_PAGES_PER_COLOR = 30;
const STATE_FILE = process.env.STATE_FILE ? path.resolve(process.env.STATE_FILE) : path.join(ROOT, "state.json");
const PROFILE_DIR = process.env.PROFILE_DIR ? path.resolve(process.env.PROFILE_DIR) : path.join(ROOT, "profile");
const ENV_FILE = path.join(ROOT, ".env");

function loadEnv() {
  if (!existsSync(ENV_FILE)) return;
  for (const line of readFileSync(ENV_FILE, "utf8").split(/\r?\n/)) {
    const match = line.match(/^\s*(?:export\s+)?([A-Z_][A-Z0-9_]*)\s*=\s*(.*?)\s*$/);
    if (!match || match[1] in process.env) continue;
    let value = match[2];
    const quoted = value.match(/^(["'])([\s\S]*)\1$/);
    if (quoted) value = quoted[2];
    else value = value.replace(/\s+#.*$/, "");
    process.env[match[1]] = value;
  }
}

const VALUE_OPTIONS = new Set(["watch", "minbat", "maxprice"]);
const FLAG_OPTIONS = new Set(["cdp", "headless", "chatid", "help"]);

function parseArgs(argv) {
  const options = {};
  for (let i = 0; i < argv.length; i++) {
    const raw = argv[i];
    if (!raw.startsWith("--")) throw new Error("Неизвестный аргумент: " + raw);
    const equalAt = raw.indexOf("=");
    const name = raw.slice(2, equalAt === -1 ? undefined : equalAt).toLowerCase();
    let value = equalAt === -1 ? undefined : raw.slice(equalAt + 1);
    if (FLAG_OPTIONS.has(name)) {
      if (value === undefined) value = true;
      else value = !["false", "0", "no"].includes(value.toLowerCase());
    } else if (VALUE_OPTIONS.has(name)) {
      if (value === undefined && name === "watch") value = true;
      else if (value === undefined) {
        const next = argv[i + 1];
        if (!next || next.startsWith("--")) throw new Error("Укажи значение для --" + name);
        value = next;
        i++;
      }
    } else {
      throw new Error("Неизвестный параметр: --" + name);
    }
    options[name] = value;
  }
  return options;
}

function parseNumber(value, fallback, label, { min = -Infinity, max = Infinity } = {}) {
  if (value === undefined || value === null || value === "") return fallback;
  const number = Number(value);
  if (!Number.isFinite(number) || number < min || number > max) {
    throw new Error(label + " должно быть числом от " + min + " до " + max);
  }
  return number;
}

function getConfig(args) {
  const interval =
    args.watch === undefined
      ? parseNumber(process.env.INTERVAL, 0, "INTERVAL", { min: 0 })
      : args.watch === true
        ? 60
        : parseNumber(args.watch, NaN, "--watch", { min: 0 });
  if (interval > 0 && interval < 15) {
    throw new Error("Интервал мониторинга должен быть не меньше 15 секунд.");
  }
  return {
    interval,
    minBattery: parseNumber(args.minbat ?? process.env.MIN_BAT, 0, "MIN_BAT", { min: 0, max: 100 }),
    maxPrice: parseNumber(args.maxprice ?? process.env.MAX_PRICE, Infinity, "MAX_PRICE", { min: 0 }),
    cdp: Boolean(args.cdp),
    headless: Boolean(args.headless),
    chatId: process.env.TG_CHAT_ID,
    token: process.env.TG_TOKEN,
  };
}

function printHelp() {
  console.log([
    "Clevertronic iPhone monitor",
    "",
    "Запуск:",
    "  npm start                         один проход, таблица в консоли",
    "  npm start -- --cdp                один проход через открытый Chrome",
    "  npm start -- --cdp --watch=60     мониторинг раз в 60 секунд",
    "  npm run watch                     запуск через start.ps1 и Chrome с CDP",
    "  npm run chatid                    показать chat id после /start боту",
    "",
    "Параметры:",
    "  --watch[=секунды]  мониторинг; без значения — 60 секунд",
    "  --minbat=90        минимальный заряд батареи",
    "  --maxprice=800     максимальная цена в евро",
    "  --headless         запускать отдельный браузер без окна",
    "  --cdp              подключиться к Chrome на 127.0.0.1:9222",
    "  --chatid            получить chat id из последних сообщений боту",
    "",
    "Настройки .env: MIN_BAT, MAX_PRICE, INTERVAL, TG_TOKEN, TG_CHAT_ID",
  ].join("\n"));
}

loadEnv();
const args = parseArgs(process.argv.slice(2));
if (args.help) {
  printHelp();
  process.exit(0);
}
const config = getConfig(args);

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const eur = (value) => Number(value).toFixed(2).replace(".", ",") + " €";
const escapeHtml = (value) =>
  String(value).replace(/[&<>"']/g, (char) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;",
  })[char]);

async function telegramRequest(method, body = {}, signal) {
  if (!config.token) throw new Error("В .env не задан TG_TOKEN.");
  const response = await fetch("https://api.telegram.org/bot" + config.token + "/" + method, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
    signal,
  });
  const result = await response.json().catch(() => null);
  if (!response.ok || !result?.ok) {
    throw new Error("Telegram " + method + ": " + (result?.description || "HTTP " + response.status));
  }
  return result.result;
}

async function sendTelegram(message) {
  if (!config.token || !config.chatId) {
    console.log("[Telegram не настроен]\n" + message.replace(/<[^>]+>/g, ""));
    return;
  }
  try {
    await telegramRequest("sendMessage", {
      chat_id: config.chatId,
      text: message,
      parse_mode: "HTML",
      disable_web_page_preview: true,
    });
  } catch (error) {
    console.error("Telegram:", error.message);
  }
}

async function showChatId() {
  if (!config.token) throw new Error("Сначала добавь TG_TOKEN в .env.");
  const updates = await telegramRequest("getUpdates", { timeout: 0 });
  const ids = new Set();
  for (const update of updates) {
    const message = update.message || update.edited_message || update.channel_post;
    if (message?.chat?.id != null) ids.add(String(message.chat.id));
  }
  console.log(
    ids.size
      ? "Chat ID: " + [...ids].join(", ")
      : "Новых сообщений нет. Напиши боту /start и запусти команду ещё раз."
  );
}

function loadState() {
  if (!existsSync(STATE_FILE)) return { initialized: false, units: {} };
  let parsed;
  try {
    parsed = JSON.parse(readFileSync(STATE_FILE, "utf8"));
  } catch (error) {
    throw new Error("state.json повреждён. Исправь или удали его, затем перезапусти: " + error.message);
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("state.json имеет неверный формат.");
  }
  if (parsed.schema === 1 && parsed.units && typeof parsed.units === "object") {
    return { initialized: Boolean(parsed.initialized), units: parsed.units };
  }
  return { initialized: Object.keys(parsed).length > 0, units: parsed };
}

function saveState(state) {
  const temporary = STATE_FILE + "." + process.pid + ".tmp";
  try {
    writeFileSync(
      temporary,
      JSON.stringify({ schema: 1, initialized: state.initialized, units: state.units }, null, 2),
      "utf8"
    );
    renameSync(temporary, STATE_FILE);
  } finally {
    if (existsSync(temporary)) rmSync(temporary, { force: true });
  }
}

let manualChallengeMode = false;
let cloudflareNoticeSent = false;

async function launchBrowser() {
  if (config.cdp) {
    let browser;
    try {
      browser = await chromium.connectOverCDP("http://127.0.0.1:9222", { timeout: 5000 });
    } catch (error) {
      throw new Error(
        "Не удалось подключиться к Chrome на порту 9222. Запусти Chrome с --remote-debugging-port=9222. " +
          error.message
      );
    }
    const context = browser.contexts()[0];
    if (!context) {
      await browser.close();
      throw new Error("В Chrome не найден открытый профиль браузера.");
    }
    return { browser, context, ownsContext: false };
  }

  let context;
  try {
    context = await chromium.launchPersistentContext(PROFILE_DIR, {
      headless: config.headless,
      channel: "chrome",
      viewport: { width: 1200, height: 800 },
    });
  } catch {
    try {
      context = await chromium.launchPersistentContext(PROFILE_DIR, {
        headless: config.headless,
        viewport: { width: 1200, height: 800 },
      });
    } catch (error) {
      throw new Error("Не удалось запустить браузер Playwright: " + error.message);
    }
  }
  await context.route("**/*", (route) => {
    if (!manualChallengeMode && ["image", "font", "media"].includes(route.request().resourceType())) {
      return route.abort();
    }
    return route.continue();
  });
  return { browser: null, context, ownsContext: true };
}

let connectedBrowser = null;
let context;
let page;
let ownsContext = false;
let pageWasCreated = false;
let shuttingDown = false;

async function ensurePage() {
  if (!page || page.isClosed()) {
    const existingSitePage = context.pages().find(
      (candidate) => !candidate.isClosed() && candidate.url().startsWith("https://www.clevertronic.de/")
    );
    if (existingSitePage) {
      page = existingSitePage;
    } else {
      page = await context.newPage();
      pageWasCreated = true;
    }
  }
  if (!page.url().startsWith("https://www.clevertronic.de/")) {
    await page.goto(START, { waitUntil: "domcontentloaded", timeout: 60_000 });
  }
  return page;
}

async function fetchColors() {
  const currentPage = await ensurePage();
  return currentPage.evaluate(async ({ start, conditionId }) => {
    const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
    const isCloudflareChallenge = (html, response) =>
      response?.headers.get("cf-mitigated")?.toLowerCase() === "challenge" ||
      /cf-chl-|__cf_chl_|challenge-platform|cf-turnstile|just a moment|verify you are human|checking your browser/i.test(html || "");
    async function request(url) {
      let lastError;
      for (let attempt = 1; attempt <= 3; attempt++) {
        try {
          const controller = new AbortController();
          const timer = setTimeout(() => controller.abort(), 20_000);
          let response;
          try {
            response = await fetch(url, { credentials: "include", signal: controller.signal });
          } finally {
            clearTimeout(timer);
          }
          if (!response.ok) {
            const html = response.status === 403 ? await response.clone().text().catch(() => "") : "";
            if (isCloudflareChallenge(html, response)) {
              throw new Error("CLOUDFLARE_CHALLENGE:" + response.url);
            }
            const error = new Error("HTTP " + response.status);
            error.status = response.status;
            throw error;
          }
          return response;
        } catch (error) {
          lastError = error;
          if (error.status === 403 || /CLOUDFLARE_CHALLENGE/.test(error.message)) break;
          if (attempt < 3) await wait(500 * attempt);
        }
      }
      const forbidden = lastError?.status === 403
        ? " (доступ запрещён; повторы в этом цикле прекращены)"
        : "";
      throw new Error(
        "Не удалось загрузить страницу товара: " + (lastError?.message || "ошибка запроса") + forbidden
      );
    }

    const response = await request(start);
    const html = await response.text();
    if (isCloudflareChallenge(html, response)) {
      throw new Error("CLOUDFLARE_CHALLENGE:" + response.url);
    }
    const document = new DOMParser().parseFromString(html, "text/html");
    const options = [...document.querySelectorAll(
      'button.configurator__option[data-filter-id="pe_17"]'
    )];
    const colors = options
      .map((button) => {
        const atid = button.dataset.atid;
        const color = button.dataset.filterValue || "";
        const url = button.dataset.url || "";
        if (!/^\d+$/.test(atid || "") || !url) return null;
        const productUrl = new URL(url, location.origin);
        if (productUrl.origin !== location.origin) return null;
        productUrl.searchParams.set("t", "1");
        productUrl.searchParams.set("ok", conditionId);
        return { atid, color, url: productUrl.href };
      })
      .filter((color) => color && /256gb/i.test(color.url) && !/gold|wüste|wueste|desert/i.test(color.color + " " + color.url));

    if (!colors.length) throw new Error("Не найдены варианты цвета для модели 256 GB.");
    return [...new Map(colors.map((color) => [color.atid, color])).values()];
  }, { start: START, conditionId: CONDITION_ID });
}

function cloudflareChallengeUrl(error) {
  const message = String(error?.message || error);
  const match = message.match(/CLOUDFLARE_CHALLENGE:(https:\/\/[^\s]+)/i);
  if (!match) return null;
  try {
    const url = new URL(match[1]);
    if (url.protocol === "https:" && ["www.clevertronic.de", "clevertronic.de"].includes(url.hostname)) {
      return url.href;
    }
  } catch {
    // Use the standard product page if the response URL cannot be parsed.
  }
  return "https://www.clevertronic.de/";
}

async function cloudflareChallengeVisible(candidatePage) {
  return candidatePage.evaluate(() => {
    const text = (document.title || "") + "\n" + (document.body?.innerText || "");
    return /cf-chl-|__cf_chl_|challenge-platform|cf-turnstile|just a moment|verify you are human|checking your browser/i.test(text) ||
      Boolean(document.querySelector("#challenge-form, #cf-challenge-running, #challenge-stage, .cf-turnstile"));
  });
}

async function waitForManualCloudflare(challengeUrl) {
  if (config.headless) {
    console.error("Проверка Cloudflare требует видимого браузера; запущен headless-режим.");
    return false;
  }

  manualChallengeMode = true;
  let currentPage;
  try {
    currentPage = await ensurePage();
  } catch (error) {
    manualChallengeMode = false;
    console.error("Не удалось открыть страницу проверки:", error.message);
    return false;
  }
  const targetUrl = challengeUrl || "https://www.clevertronic.de/";
  try {
    await currentPage.goto(targetUrl, { waitUntil: "domcontentloaded", timeout: 60_000 });
  } catch (error) {
    console.error("Не удалось загрузить страницу проверки:", error.message);
  }

  console.error("Обнаружена проверка Cloudflare. Пройди её вручную в noVNC; ожидание — до 15 минут.");
  if (!cloudflareNoticeSent) {
    cloudflareNoticeSent = true;
    await sendTelegram(
      "⚠️ <b>Нужна ручная проверка Cloudflare</b>\nПодключись к noVNC через SSH-туннель и пройди её в браузере. После этого скрапер продолжит автоматически."
    );
  }

  const startedAt = Date.now();
  const deadline = startedAt + 15 * 60_000;
  let challengeSeen = false;
  while (!stopping && Date.now() < deadline) {
    const visible = await cloudflareChallengeVisible(currentPage).catch(() => false);
    if (visible) {
      challengeSeen = true;
    } else if (challengeSeen) {
      await delay(1200);
      const stillVisible = await cloudflareChallengeVisible(currentPage).catch(() => false);
      if (!stillVisible) {
        await currentPage.goto("https://www.clevertronic.de/", {
          waitUntil: "domcontentloaded",
          timeout: 60_000,
        }).catch(() => {});
        manualChallengeMode = false;
        cloudflareNoticeSent = false;
        console.log("Проверка Cloudflare пройдена; повторяю проверку товаров.");
        return true;
      }
    } else if (Date.now() - startedAt >= 20_000) {
      console.error("Страница проверки не появилась в браузере; текущая проверка завершится с ошибкой.");
      manualChallengeMode = false;
      return false;
    }
    await Promise.race([delay(1000), stopped]);
  }

  manualChallengeMode = false;
  if (challengeSeen && !stopping) console.error("Истекло время ожидания ручной проверки Cloudflare.");
  return false;
}

async function fetchUnits(colors) {
  const currentPage = await ensurePage();
  return currentPage.evaluate(async ({ colors, conditionId, maxPages }) => {
    const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
    const isCloudflareChallenge = (html, response) =>
      response?.headers.get("cf-mitigated")?.toLowerCase() === "challenge" ||
      /cf-chl-|__cf_chl_|challenge-platform|cf-turnstile|just a moment|verify you are human|checking your browser/i.test(html || "");
    async function request(url, label) {
      let lastError;
      for (let attempt = 1; attempt <= 3; attempt++) {
        try {
          const controller = new AbortController();
          const timer = setTimeout(() => controller.abort(), 20_000);
          let response;
          try {
            response = await fetch(url, { credentials: "include", signal: controller.signal });
          } finally {
            clearTimeout(timer);
          }
          if (!response.ok) {
            const html = response.status === 403 ? await response.clone().text().catch(() => "") : "";
            if (isCloudflareChallenge(html, response)) {
              throw new Error("CLOUDFLARE_CHALLENGE:" + response.url);
            }
            const error = new Error("HTTP " + response.status);
            error.status = response.status;
            throw error;
          }
          return response;
        } catch (error) {
          lastError = error;
          if (error.status === 403 || /CLOUDFLARE_CHALLENGE/.test(error.message)) break;
          if (attempt < 3) await wait(500 * attempt);
        }
      }
      const forbidden = lastError?.status === 403
        ? " (доступ запрещён; повторы в этом цикле прекращены)"
        : "";
      throw new Error(label + ": " + (lastError?.message || "ошибка запроса") + forbidden);
    }

    const results = [];
    for (const color of colors) {
      const seen = new Set();
      let offset = 0;
      let completed = false;
      for (let pageNumber = 0; pageNumber < maxPages; pageNumber++) {
        const endpoint = new URL("/shopController.php", location.origin);
        endpoint.searchParams.set("objective", "getunitrail");
        endpoint.searchParams.set("atid", color.atid);
        endpoint.searchParams.set("ok", conditionId);
        endpoint.searchParams.set("offset", String(offset));
        endpoint.searchParams.set("newbat", "");
        endpoint.searchParams.set("no_diff", "");

        const response = await request(endpoint.href, "Не удалось загрузить товары (" + color.color + ")");
        const body = await response.text();
        if (isCloudflareChallenge(body, response)) {
          throw new Error("CLOUDFLARE_CHALLENGE:" + response.url);
        }
        let payload;
        try {
          payload = JSON.parse(body);
        } catch {
          throw new Error("Сайт вернул не JSON для цвета " + color.color + " (возможно, проверка Cloudflare).");
        }
        if (typeof payload?.html !== "string") {
          throw new Error("Ответ сайта без списка товаров для цвета " + color.color + ".");
        }

        const document = new DOMParser().parseFromString(payload.html, "text/html");
        const cards = [...document.querySelectorAll("article.unit_card")];
        if (!cards.length) {
          completed = true;
          break;
        }

        let added = 0;
        for (const card of cards) {
          const id = card.dataset.articleId;
          const price = Number(card.dataset.price);
          if (!id || !Number.isFinite(price) || seen.has(id)) continue;
          seen.add(id);
          added++;
          const rawBattery = card.dataset.battery;
          const parsedBattery = rawBattery === undefined || rawBattery === "" ? null : Number(rawBattery);
          const image = card.querySelector("img.unit_card__image") || card.querySelector("img");
          const rawImageUrl = image?.getAttribute("data-src") || image?.getAttribute("src") || "";
          let imageUrl = null;
          try {
            const parsedImageUrl = new URL(rawImageUrl, location.origin);
            if (
              parsedImageUrl.protocol === "https:" &&
              parsedImageUrl.hostname === "assets.clevertronic.de"
            ) {
              imageUrl = parsedImageUrl.href;
            }
          } catch {
            // Ignore malformed or foreign image URLs.
          }
          results.push({
            id,
            displayId: card.dataset.displayId || id,
            color: color.color,
            price,
            battery: Number.isFinite(parsedBattery) ? parsedBattery : null,
            condition: card.dataset.condition || "",
            imageUrl,
            url: color.url,
          });
        }

        if (!added) {
          completed = true;
          break;
        }
        offset += cards.length;
        await wait(150);
      }
      if (!completed) {
        throw new Error(
          "Достигнут предел страниц (" + maxPages + ") для цвета " + color.color + "; результаты неполные."
        );
      }
    }
    return [...new Map(results.map((item) => [item.id, item])).values()];
  }, { colors, conditionId: CONDITION_ID, maxPages: MAX_PAGES_PER_COLOR });
}

let state = { initialized: false, units: {} };
let colors = [];
let successfulTicks = 0;
let failures = 0;
let alarmed = false;
let lastUnits = [];
let lastAt = null;
let lastError = null;
let activeTick = null;

function listingLine(unit) {
  return (
    "<b>" + eur(unit.price) + "</b> · " + escapeHtml(unit.color) + " · 🔋" + (unit.battery ?? "?") +
    "%\n<a href=\"" + escapeHtml(unit.url) + "\">" + escapeHtml(unit.displayId) + "</a>"
  );
}

// includeLink=false — для сообщений с кнопкой «Открыть объявление» (ссылка уже в кнопке)
function listingCaption(entry, kind, includeLink = true) {
  const unit = entry.unit;
  const caption = [
    kind === "new" ? "🆕 <b>Новое предложение</b>" : "📉 <b>Цена снизилась</b>",
    "📱 <b>iPhone 16 Pro Max · 256 GB</b>",
    "🎨 Цвет: " + escapeHtml(unit.color),
    "🔋 Батарея: " + (unit.battery == null ? "нет данных" : unit.battery + "%"),
    "✨ Состояние: " + escapeHtml(unit.condition ? "Wie neu · " + unit.condition : "Wie neu"),
  ];
  caption.push(
    entry.oldPrice == null
      ? "Цена: <b>" + eur(unit.price) + "</b>"
      : "Цена: <s>" + eur(entry.oldPrice) + "</s> → <b>" + eur(unit.price) + "</b>"
  );
  if (includeLink) caption.push('<a href="' + escapeHtml(unit.url) + '">Открыть объявление</a>');
  return caption.join("\n");
}

// ---------- Telegram: одно фото или карусель ----------
// Карусель = ОДНО сообщение с фото + кнопки ◀ n/N ▶. По нажатию бот меняет фото/подпись
// (editMessageMedia / editMessageCaption). Альбом (sendMediaGroup) кнопок не поддерживает.
const carousels = new Map(); // id -> { entries, kind, index, imageUrl }
const MAX_CAROUSELS = 100; // после перезапуска бота старые карусели перестают листаться

function openButton(unit) {
  return { text: "Открыть объявление", url: unit.url };
}

function carouselKeyboard(id, index, entries) {
  const total = entries.length;
  return {
    inline_keyboard: [
      [
        { text: "◀", callback_data: "car:" + id + ":" + ((index - 1 + total) % total) },
        { text: index + 1 + "/" + total, callback_data: "car:" + id + ":noop" },
        { text: "▶", callback_data: "car:" + id + ":" + ((index + 1) % total) },
      ],
      [openButton(entries[index].unit)],
    ],
  };
}

async function sendSinglePhoto(entry, kind) {
  await telegramRequest("sendPhoto", {
    chat_id: config.chatId,
    photo: entry.unit.imageUrl,
    caption: listingCaption(entry, kind, false),
    parse_mode: "HTML",
    reply_markup: { inline_keyboard: [[openButton(entry.unit)]] },
  });
}

async function sendCarousel(entries, kind) {
  const id = Math.random().toString(36).slice(2, 8);
  await telegramRequest("sendPhoto", {
    chat_id: config.chatId,
    photo: entries[0].unit.imageUrl,
    caption: listingCaption(entries[0], kind, false),
    parse_mode: "HTML",
    reply_markup: carouselKeyboard(id, 0, entries),
  });
  carousels.set(id, { entries, kind, index: 0, imageUrl: entries[0].unit.imageUrl });
  while (carousels.size > MAX_CAROUSELS) carousels.delete(carousels.keys().next().value);
}

async function showCarouselFrame(id, carousel, chatId, messageId, index) {
  const entry = carousel.entries[index];
  const caption = listingCaption(entry, carousel.kind, false);
  const replyMarkup = carouselKeyboard(id, index, carousel.entries);
  if (entry.unit.imageUrl === carousel.imageUrl) {
    // картинка та же (стоковое фото цвета) — меняем только подпись и кнопки
    await telegramRequest("editMessageCaption", {
      chat_id: chatId,
      message_id: messageId,
      caption,
      parse_mode: "HTML",
      reply_markup: replyMarkup,
    });
  } else {
    await telegramRequest("editMessageMedia", {
      chat_id: chatId,
      message_id: messageId,
      media: { type: "photo", media: entry.unit.imageUrl, caption, parse_mode: "HTML" },
      reply_markup: replyMarkup,
    });
    carousel.imageUrl = entry.unit.imageUrl;
  }
  carousel.index = index;
}

async function sendListingMedia(entries, kind) {
  if (!entries.length) return;
  const title = kind === "new" ? "🆕 Новые предложения" : "📉 Снижение цены";

  if (!config.token || !config.chatId) {
    await sendTelegram(
      title + "\n\n" +
      entries.map((entry) => listingCaption(entry, kind)).join("\n\n")
    );
    return;
  }

  const withPhoto = entries.filter((entry) => entry.unit.imageUrl).slice(0, 10);
  const withoutPhoto = entries.filter((entry) => !entry.unit.imageUrl);

  if (withPhoto.length) {
    try {
      if (withPhoto.length === 1) await sendSinglePhoto(withPhoto[0], kind);
      else await sendCarousel(withPhoto, kind);
    } catch (error) {
      console.error("Telegram, отправка фото:", error.message);
      await sendTelegram(
        title + "\n\n" +
        withPhoto.map((entry) => listingCaption(entry, kind)).join("\n\n")
      );
    }
  }

  if (withoutPhoto.length) {
    await sendTelegram(
      title + " (фото нет)\n\n" +
      withoutPhoto.map((entry) => listingCaption(entry, kind)).join("\n\n")
    );
  }
}

function statusText() {
  if (!lastAt) {
    return lastError
      ? "Пока нет успешной проверки. Последняя ошибка: " + escapeHtml(lastError)
      : "Пока не было проверки.";
  }
  const checkedAt = lastAt.toLocaleTimeString("de-DE");
  const ageMinutes = Math.max(0, Math.floor((Date.now() - lastAt.getTime()) / 60_000));
  const freshness = ageMinutes ? " · " + ageMinutes + " мин. назад" : "";
  const errorNotice = lastError
    ? "\n⚠️ Последняя проверка не прошла: " + escapeHtml(lastError)
    : "";
  if (!lastUnits.length) {
    return "Подходящих товаров не найдено · проверено " + checkedAt + freshness + errorNotice;
  }
  return (
    "📊 " + lastUnits.length + " шт. · проверено " + checkedAt + freshness + errorNotice + "\n\n" +
    lastUnits.slice(0, 10).map((unit, index) =>
      (index + 1) + ". <b>" + eur(unit.price) + "</b> · " + escapeHtml(unit.color) +
      " · 🔋" + (unit.battery ?? "?") + "% · <a href=\"" + escapeHtml(unit.url) + "\">" +
      escapeHtml(unit.displayId) + "</a>"
    ).join("\n")
  );
}

async function runTick({ retryAfterManualChallenge = true } = {}) {
  const startedAt = Date.now();
  try {
    if (!colors.length || successfulTicks % 20 === 0) colors = await fetchColors();
    const allUnits = await fetchUnits(colors);
    const units = allUnits
      .filter((unit) => (unit.battery ?? 0) >= config.minBattery && unit.price <= config.maxPrice)
      .sort((a, b) => a.price - b.price);
    const eligibleIds = new Set(units.map((unit) => unit.id));
    lastUnits = units;
    lastAt = new Date();
    lastError = null;

    if (config.interval === 0) {
      console.log("Цвета: " + colors.map((color) => color.color).join(", "));
      console.log("Проверка заняла " + (Date.now() - startedAt) + " мс");
      console.table(units.map((unit) => ({
        цена: eur(unit.price),
        цвет: unit.color,
        батарея: unit.battery == null ? "?" : unit.battery + "%",
        id: unit.displayId,
      })));
      return true;
    }

    const firstRun = !state.initialized;
    const newListings = [];
    const priceDrops = [];
    const present = new Set(allUnits.map((unit) => unit.id));
    for (const unit of allUnits) {
      const previous = state.units[unit.id];
      const eligible = eligibleIds.has(unit.id);
      const wasEligible = previous ? previous.eligible !== false : false;
      if (eligible && (!previous || !wasEligible)) newListings.push(unit);
      else if (eligible && unit.price < previous.price) priceDrops.push({ unit, oldPrice: previous.price });
      state.units[unit.id] = { price: unit.price, misses: 0, eligible };
    }
    for (const id of Object.keys(state.units)) {
      if (present.has(id)) continue;
      state.units[id].misses = (state.units[id].misses || 0) + 1;
      if (state.units[id].misses >= 5) delete state.units[id];
    }
    state.initialized = true;
    saveState(state);

    console.log(
      new Date().toLocaleTimeString("de-DE") + " · " + units.length + " шт. · мин " +
      (units[0] ? eur(units[0].price) : "-") + " · новых " + newListings.length +
      " · снижение " + priceDrops.length + " · " + (Date.now() - startedAt) + " мс"
    );

    if (failures >= 3 && alarmed) await sendTelegram("✅ Парсер снова работает.");
    failures = 0;
    alarmed = false;
    if (firstRun) {
      await sendTelegram("▶️ <b>Мониторинг запущен</b>\n\n" + statusText());
    } else {
      if (newListings.length) {
        const entries = newListings.slice(0, 10).map((unit) => ({ unit }));
        await sendListingMedia(entries, "new");
        if (newListings.length > entries.length) {
          await sendTelegram("…и ещё " + (newListings.length - entries.length) + " новых предложений.");
        }
      }
      if (priceDrops.length) {
        const entries = priceDrops.slice(0, 10);
        await sendListingMedia(entries, "drop");
        if (priceDrops.length > entries.length) {
          await sendTelegram("…и ещё " + (priceDrops.length - entries.length) + " снижений цены.");
        }
      }
    }
    successfulTicks++;
    return true;
  } catch (error) {
    const challengeUrl = cloudflareChallengeUrl(error);
    if (challengeUrl) {
      const cleared = await waitForManualCloudflare(challengeUrl);
      if (cleared && retryAfterManualChallenge && !stopping) {
        return runTick({ retryAfterManualChallenge: false });
      }
    }
    failures++;
    lastError = error.message;
    colors = [];
    console.error(new Date().toLocaleTimeString("de-DE") + " ошибка (" + failures + "): " + error.message);
    if (config.interval && failures >= 3 && !alarmed) {
      alarmed = true;
      await sendTelegram(
        "⚠️ <b>Парсер не работает</b>: " + escapeHtml(error.message.slice(0, 1200)) +
        "\nПроверь Chrome и страницу Clevertronic."
      );
    }
    return false;
  }
}

function tick() {
  if (activeTick) return activeTick;
  activeTick = runTick().finally(() => { activeTick = null; });
  return activeTick;
}

let stopping = false;
let stop;
const stopped = new Promise((resolve) => { stop = resolve; });
const telegramAbort = new AbortController();

process.once("SIGINT", () => {
  stopping = true;
  console.log("\nОстанавливаюсь…");
  telegramAbort.abort();
  stop();
});

async function handleBotCommand(message) {
  if (!message?.chat?.id || String(message.chat.id) !== String(config.chatId)) return;
  const match = (message.text || "").trim().match(/^\/([a-z]+)(?:@\w+)?(?:\s|$)/i);
  if (!match) return;
  const command = match[1].toLowerCase();
  if (command === "status") await sendTelegram(statusText());
  else if (command === "now") {
    await tick();
    await sendTelegram(statusText());
  } else if (command === "start" || command === "help") {
    await sendTelegram("Команды:\n/status — последние подходящие предложения\n/now — проверить прямо сейчас");
  }
}

async function answerCallback(callbackQueryId, text) {
  const body = text ? { callback_query_id: callbackQueryId, text } : { callback_query_id: callbackQueryId };
  await telegramRequest("answerCallbackQuery", body).catch(() => {});
}

// нажатия ◀ ▶ в карусели
async function handleCallback(query) {
  const message = query.message;
  if (!message?.chat?.id || String(message.chat.id) !== String(config.chatId)) return;
  const [prefix, id, action] = String(query.data || "").split(":");
  if (prefix !== "car" || !id || !action || action === "noop") return answerCallback(query.id);

  const carousel = carousels.get(id);
  const index = Number(action);
  if (!carousel || !Number.isInteger(index) || index < 0 || index >= carousel.entries.length) {
    return answerCallback(query.id, "Эта карусель устарела");
  }
  await answerCallback(query.id);
  if (index === carousel.index) return;
  try {
    await showCarouselFrame(id, carousel, message.chat.id, message.message_id, index);
  } catch (error) {
    if (!/not modified/i.test(error.message)) console.error("Карусель:", error.message);
  }
}

async function commandLoop() {
  let offset = null;
  while (!stopping) {
    try {
      if (offset === null) {
        const pending = await telegramRequest("getUpdates", { timeout: 0 }, telegramAbort.signal);
        offset = pending.length ? pending[pending.length - 1].update_id + 1 : 0;
        continue;
      }
      const updates = await telegramRequest("getUpdates", { offset, timeout: 25 }, telegramAbort.signal);
      for (const update of updates) {
        offset = update.update_id + 1;
        if (update.callback_query) await handleCallback(update.callback_query);
        else await handleBotCommand(update.message || update.edited_message);
      }
    } catch (error) {
      if (stopping) break;
      console.error("Команды Telegram:", error.message);
      await Promise.race([delay(5000), stopped]);
    }
  }
}

async function cleanup() {
  shuttingDown = true;
  if (pageWasCreated && page && !page.isClosed()) await page.close().catch(() => {});
  if (ownsContext && context) await context.close().catch(() => {});
  else if (connectedBrowser?.isConnected()) await connectedBrowser.close().catch(() => {});
}

if (args.chatid) {
  await showChatId();
  process.exit(0);
}

try {
  state = loadState();
  ({ browser: connectedBrowser, context, ownsContext } = await launchBrowser());
  // если Chrome умер — выходим с ошибкой, Docker (restart: unless-stopped) поднимет контейнер заново
  connectedBrowser?.on("disconnected", () => {
    if (shuttingDown || stopping) return;
    console.error("Chrome отключился – выхожу.");
    process.exit(1);
  });
  await ensurePage();
  if (config.interval === 0) {
    const succeeded = await tick();
    await cleanup();
    process.exitCode = succeeded ? 0 : 1;
  } else {
    console.log("Мониторинг каждые ~" + config.interval + " сек. Ctrl+C — остановка.");
    const commandTask = config.token && config.chatId ? commandLoop() : Promise.resolve();
    await tick();
    while (!stopping) {
      await Promise.race([delay(config.interval * 1000), stopped]);
      if (stopping) break;
      await tick();
    }
    await commandTask;
    await cleanup();
  }
} catch (error) {
  console.error(error.message);
  await cleanup();
  process.exitCode = 1;
}
