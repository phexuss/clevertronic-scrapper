// clevertronic.de -> Telegram. iPhone 16 Pro Max 256GB, Wie neu (ok=11), все цвета кроме золотого (Wüstentitan)
//
// Запуск:
//   node clevertronic-tg.mjs --cdp                 разово: таблица в консоли
//   node clevertronic-tg.mjs --cdp --watch=60      мониторинг + уведомления в Telegram
//   node clevertronic-tg.mjs --chatid              узнать свой chat id (после /start боту)
// Флаги (или .env): --minbat=90 (MIN_BAT), --maxprice=800 (MAX_PRICE), --watch=60 (INTERVAL)
// Команды боту: /status – топ дешёвых сейчас, /now – проверить прямо сейчас
import { chromium } from "playwright";
import { readFileSync, writeFileSync, existsSync } from "node:fs";

const START =
  "https://www.clevertronic.de/kaufen/handy-kaufen/apple/iphone-16-pro-max/auswahl/21872/apple-iphone-16-pro-max-256gb-titan-schwarz?t=1&ok=11&mfvi=46158";
const OK = "11"; // Wie neu
const EXCLUDE = "gold|w[uü]ste|desert";
const STORAGE = "256gb";
const STATE_FILE = "state.json";

// ---------- конфиг ----------
const args = Object.fromEntries(
  process.argv.slice(2).map((a) => {
    const [k, v] = a.replace(/^--/, "").split("=");
    return [k, v ?? true];
  })
);
if (existsSync(".env")) {
  for (const line of readFileSync(".env", "utf8").split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z_]+)\s*=\s*(.*?)\s*$/);
    if (m && !(m[1] in process.env)) process.env[m[1]] = m[2].replace(/^["']|["']$/g, "");
  }
}
const { TG_TOKEN, TG_CHAT_ID } = process.env;
const num = (v, d) => (v != null && v !== "" ? Number(v) : d);
const interval = args.watch === true ? 60 : num(args.watch ?? process.env.INTERVAL, 0);
const minBat = num(args.minbat ?? process.env.MIN_BAT, 0);
const maxPrice = num(args.maxprice ?? process.env.MAX_PRICE, Infinity);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const eur = (n) => n.toFixed(2).replace(".", ",") + " €";
const esc = (s) => String(s).replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" }[c]));

// ---------- Telegram ----------
const tgApi = async (method, body = {}) => {
  const r = await fetch(`https://api.telegram.org/bot${TG_TOKEN}/${method}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  return r.json();
};
async function send(text) {
  if (!TG_TOKEN || !TG_CHAT_ID) return console.log("[telegram не настроен]\n" + text.replace(/<[^>]+>/g, ""));
  const j = await tgApi("sendMessage", {
    chat_id: TG_CHAT_ID,
    text,
    parse_mode: "HTML",
    disable_web_page_preview: true,
  }).catch((e) => ({ ok: false, description: e.message }));
  if (!j.ok) console.error("Telegram:", j.description);
}

if (args.chatid) {
  if (!TG_TOKEN) (console.log("Сначала впиши TG_TOKEN в .env"), process.exit(1));
  const j = await tgApi("getUpdates");
  const ids = new Set((j.result || []).map((u) => u.message?.chat?.id).filter(Boolean));
  console.log(ids.size ? "Твой chat id: " + [...ids].join(", ") : "Сообщений нет. Напиши боту /start и запусти снова.");
  process.exit(0);
}

// ---------- браузер ----------
let browser, ctx, page;
if (args.cdp) {
  // подключаемся к Chrome, который запущен вручную с --remote-debugging-port=9222
  browser = await chromium.connectOverCDP("http://127.0.0.1:9222");
  ctx = browser.contexts()[0];
} else {
  ctx = await chromium
    .launchPersistentContext("profile", {
      headless: !!args.headless,
      channel: "chrome",
      viewport: { width: 1200, height: 800 },
    })
    .catch(() => chromium.launchPersistentContext("profile", { headless: !!args.headless }));
  await ctx.route("**/*", (r) =>
    ["image", "font", "media", "stylesheet"].includes(r.request().resourceType()) ? r.abort() : r.continue()
  );
}

async function ensurePage() {
  const onSite = (p) => !p.isClosed() && p.url().includes("clevertronic.de");
  if (page && onSite(page)) return page;
  page = ctx.pages().find(onSite) ?? (await ctx.newPage());
  if (!onSite(page)) await page.goto(START, { waitUntil: "domcontentloaded", timeout: 60000 });
  return page;
}

// ---------- данные ----------
async function fetchColors() {
  const p = await ensurePage();
  return p.evaluate(
    async ({ START, EXCLUDE, STORAGE }) => {
      const r = await fetch(START, { credentials: "include" });
      if (!r.ok) throw new Error("HTTP " + r.status + " на странице товара");
      const doc = new DOMParser().parseFromString(await r.text(), "text/html");
      const ex = new RegExp(EXCLUDE, "i");
      const st = new RegExp(STORAGE, "i");
      return [...doc.querySelectorAll('button.configurator__option[data-filter-id="pe_17"]')]
        .map((b) => ({ atid: b.dataset.atid, color: b.dataset.filterValue, url: b.dataset.url }))
        .filter((c) => st.test(c.url) && !ex.test(c.color) && !ex.test(c.url));
    },
    { START, EXCLUDE, STORAGE }
  );
}

async function fetchUnits(colors) {
  const p = await ensurePage();
  return p.evaluate(
    async ({ colors, OK }) => {
      const parse = (h) => new DOMParser().parseFromString(h, "text/html");
      const all = await Promise.all(
        colors.map(async (c) => {
          const out = [];
          const seen = new Set();
          let offset = 0;
          for (let i = 0; i < 30; i++) {
            const r = await fetch(
              `/shopController.php?objective=getunitrail&atid=${c.atid}&ok=${OK}&offset=${offset}&newbat=&no_diff=`,
              { credentials: "include" }
            );
            if (!r.ok) {
              if (i === 0) throw new Error("HTTP " + r.status + " (" + c.color + ")");
              break;
            }
            const j = await r.json().catch(() => null);
            if (!j) throw new Error("ответ не JSON – возможно Cloudflare");
            const cards = [...parse(j.html || "").querySelectorAll("article.unit_card")];
            if (!cards.length) break;
            let added = 0;
            for (const a of cards) {
              const id = a.dataset.articleId;
              if (seen.has(id)) continue;
              seen.add(id);
              added++;
              out.push({
                id,
                displayId: a.dataset.displayId,
                color: c.color,
                price: Number(a.dataset.price),
                battery: Number(a.dataset.battery) || null,
                condition: a.dataset.condition,
                url: location.origin + c.url + "?t=1&ok=" + OK,
              });
            }
            if (!added) break;
            offset += cards.length;
          }
          return out;
        })
      );
      return all.flat();
    },
    { colors, OK }
  );
}

// ---------- логика ----------
const state = existsSync(STATE_FILE) ? JSON.parse(readFileSync(STATE_FILE, "utf8")) : {};
let busy = false, colors = [], ticks = 0, fails = 0, alarmed = false;
let lastUnits = [], lastAt = null;

const line = (u) =>
  `<b>${eur(u.price)}</b> · ${esc(u.color)} · 🔋${u.battery ?? "?"}%\n` +
  `<a href="${esc(u.url)}">${esc(u.displayId)}</a>`;

function statusText() {
  if (!lastUnits.length) return "Пока ничего не найдено (или ещё не было проверки).";
  return (
    `📊 ${lastUnits.length} шт. · проверено ${lastAt.toLocaleTimeString("de-DE")}\n\n` +
    lastUnits
      .slice(0, 10)
      .map((u, i) => `${i + 1}. <b>${eur(u.price)}</b> · ${esc(u.color)} · 🔋${u.battery ?? "?"}% · <a href="${esc(u.url)}">${esc(u.displayId)}</a>`)
      .join("\n")
  );
}

async function tick() {
  if (busy) return;
  busy = true;
  const t0 = Date.now();
  try {
    if (!colors.length || ticks % 20 === 0) colors = await fetchColors(); // список цветов обновляем редко
    ticks++;
    const units = (await fetchUnits(colors))
      .filter((u) => (u.battery ?? 0) >= minBat && u.price <= maxPrice)
      .sort((a, b) => a.price - b.price);
    lastUnits = units;
    lastAt = new Date();

    if (fails >= 3 && alarmed) await send("✅ Парсер снова работает");
    fails = 0;
    alarmed = false;

    if (!interval) {
      console.log(`цвета: ${colors.map((c) => c.color).join(", ")} · ${Date.now() - t0} мс`);
      return console.table(
        units.map((u) => ({
          цена: eur(u.price),
          цвет: u.color,
          батарея: u.battery != null ? u.battery + "%" : "?",
          id: u.displayId,
        }))
      );
    }

    // --- сравнение с прошлым состоянием ---
    const firstRun = Object.keys(state).length === 0;
    const news = [], drops = [];
    const present = new Set(units.map((u) => u.id));
    for (const u of units) {
      const s = state[u.id];
      if (!s) news.push(u);
      else if (u.price < s.price) drops.push({ u, old: s.price });
      state[u.id] = { price: u.price, miss: 0 };
    }
    for (const id of Object.keys(state)) {
      if (present.has(id)) continue;
      state[id].miss = (state[id].miss || 0) + 1;
      if (state[id].miss >= 5) delete state[id]; // продан/пропал (5 проверок подряд)
    }
    writeFileSync(STATE_FILE, JSON.stringify(state));

    console.log(
      `${new Date().toLocaleTimeString("de-DE")} · ${units.length} шт. · мин ${units[0] ? eur(units[0].price) : "-"} · новых ${news.length} · упало ${drops.length} · ${Date.now() - t0} мс`
    );

    if (firstRun) {
      await send("▶️ <b>Мониторинг запущен</b>\n\n" + statusText());
    } else {
      if (news.length)
        await send(
          "🆕 <b>Новые</b>\n\n" + news.slice(0, 10).map(line).join("\n\n") +
            (news.length > 10 ? `\n\n…и ещё ${news.length - 10}` : "")
        );
      if (drops.length)
        await send(
          "📉 <b>Цена упала</b>\n\n" +
            drops.slice(0, 10).map(({ u, old }) => `${eur(old)} → ${line(u)}`).join("\n\n")
        );
    }
  } catch (e) {
    fails++;
    colors = []; // в следующий раз перечитаем
    console.error(`${new Date().toLocaleTimeString("de-DE")} ошибка (${fails}): ${e.message}`);
    if (interval && fails >= 3 && !alarmed) {
      alarmed = true;
      await send(
        `⚠️ <b>Парсер не работает</b>: ${esc(e.message)}\nОткрой окно Chrome, пройди проверку Cloudflare или обнови страницу.`
      );
    }
  } finally {
    busy = false;
  }
}

// ---------- команды бота ----------
async function commands() {
  if (!TG_TOKEN || !TG_CHAT_ID) return;
  let offset = 0;
  for (;;) {
    try {
      const j = await fetch(`https://api.telegram.org/bot${TG_TOKEN}/getUpdates?timeout=30&offset=${offset}`).then((r) => r.json());
      for (const u of j.result || []) {
        offset = u.update_id + 1;
        const m = u.message;
        if (!m || String(m.chat.id) !== String(TG_CHAT_ID)) continue;
        const cmd = (m.text || "").trim().split(/[ @]/)[0];
        if (cmd === "/status") await send(statusText());
        else if (cmd === "/now") (await tick(), await send(statusText()));
        else if (cmd === "/start" || cmd === "/help") await send("Команды:\n/status – топ дешёвых сейчас\n/now – проверить прямо сейчас");
      }
    } catch {
      await sleep(5000);
    }
  }
}

// ---------- запуск ----------
if (!interval) {
  await tick();
  await (browser ?? ctx).close();
  process.exit(0);
}
commands();
console.log(`Мониторинг каждые ~${interval} c. Ctrl+C – выход.`);
for (;;) {
  await tick();
  await sleep(interval * 1000 * (0.8 + Math.random() * 0.4)); // небольшой разброс, чтобы не стучать по часам
}
