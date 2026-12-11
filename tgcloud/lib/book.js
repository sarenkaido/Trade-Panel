import { fetch } from 'sdk';
// ---- order book (depth) adapters: public endpoints only, no API keys. Sizes are normalised to BASE units (coins).
async function bookJson(url, ms) {
  const r = await fetch(url, { headers: { "User-Agent": "Mozilla/5.0", "Cache-Control": "no-cache" }, cf: { cacheTtl: 0, cacheEverything: false }, signal: AbortSignal.timeout(ms || 4000) });
  if (!r.ok) throw new Error(new URL(url).hostname + " " + r.status);
  return r.json();
}
function bookRows(a, mult) {
  const m = Number(mult) > 0 ? Number(mult) : 1;
  return (Array.isArray(a) ? a : []).map((r) => Array.isArray(r)
    ? [Number(r[0]), Number(r[1]) * m]
    : [Number(r && (r.p ?? r.price)), Number(r && (r.s ?? r.size ?? r.q ?? r.qty ?? r.amount)) * m]
  ).filter((r) => r[0] > 0 && r[1] > 0);
}
function bookDone(bids, asks, approx) {
  bids.sort((a, b) => b[0] - a[0]); asks.sort((a, b) => a[0] - b[0]);
  if (!bids.length || !asks.length) throw new Error("empty order book (symbol not listed on this exchange?)");
  return { bids: bids.slice(0, 1500), asks: asks.slice(0, 1500), approx: !!approx, t: Date.now() };
}
async function fetchBook(ex, c, perp) {
  const S = c + "USDT";
  if (ex === "binance") {
    const d = await bookJson(perp ? "https://fapi.binance.com/fapi/v1/depth?symbol=" + S + "&limit=1000" : "https://api.binance.com/api/v3/depth?symbol=" + S + "&limit=1000");
    return bookDone(bookRows(d.bids), bookRows(d.asks));
  }
  if (ex === "bybit") {
    const d = await bookJson("https://api.bybit.com/v5/market/orderbook?category=" + (perp ? "linear" : "spot") + "&symbol=" + S + "&limit=200");
    return bookDone(bookRows(d?.result?.b), bookRows(d?.result?.a));
  }
  if (ex === "okx") {
    const id = c + "-USDT" + (perp ? "-SWAP" : "");
    const [d, m] = await Promise.all([
      bookJson("https://www.okx.com/api/v5/market/books?instId=" + id + "&sz=400"),
      perp ? bookJson("https://www.okx.com/api/v5/public/instruments?instType=SWAP&instId=" + id).catch(() => null) : null,
    ]);
    const mult = perp ? Number(m?.data?.[0]?.ctVal) || 0 : 1, b = d?.data?.[0] || {};
    return bookDone(bookRows(b.bids, mult || 1), bookRows(b.asks, mult || 1), perp && !mult);
  }
  if (ex === "bitget") {
    const d = await bookJson(perp
      ? "https://api.bitget.com/api/v2/mix/market/merge-depth?productType=USDT-FUTURES&symbol=" + S + "&limit=max"
      : "https://api.bitget.com/api/v2/spot/market/orderbook?symbol=" + S + "&type=step0&limit=150");
    return bookDone(bookRows(d?.data?.bids), bookRows(d?.data?.asks));
  }
  if (ex === "gate") {
    const cp = c + "_USDT";
    if (!perp) { const d = await bookJson("https://api.gateio.ws/api/v4/spot/order_book?currency_pair=" + cp + "&limit=100"); return bookDone(bookRows(d.bids), bookRows(d.asks)); }
    const [d, m] = await Promise.all([
      bookJson("https://api.gateio.ws/api/v4/futures/usdt/order_book?contract=" + cp + "&limit=100"),
      bookJson("https://api.gateio.ws/api/v4/futures/usdt/contracts/" + cp).catch(() => null),
    ]);
    const mult = Number(m?.quanto_multiplier) || 0;
    return bookDone(bookRows(d.bids, mult || 1), bookRows(d.asks, mult || 1), !mult);
  }
  if (ex === "mexc") {
    if (!perp) { const d = await bookJson("https://api.mexc.com/api/v3/depth?symbol=" + S + "&limit=1000"); return bookDone(bookRows(d.bids), bookRows(d.asks)); }
    const [d, m] = await Promise.all([
      bookJson("https://contract.mexc.com/api/v1/contract/depth/" + c + "_USDT?limit=100"),
      bookJson("https://contract.mexc.com/api/v1/contract/detail?symbol=" + c + "_USDT").catch(() => null),
    ]);
    const mult = Number(m?.data?.contractSize) || 0;
    return bookDone(bookRows(d?.data?.bids, mult || 1), bookRows(d?.data?.asks, mult || 1), !mult);
  }
  if (ex === "kucoin") {
    if (!perp) { const d = await bookJson("https://api.kucoin.com/api/v1/market/orderbook/level2_100?symbol=" + c + "-USDT"); return bookDone(bookRows(d?.data?.bids), bookRows(d?.data?.asks)); }
    const sym = c + "USDTM";
    const [d, m] = await Promise.all([
      bookJson("https://api-futures.kucoin.com/api/v1/level2/depth100?symbol=" + sym),
      bookJson("https://api-futures.kucoin.com/api/v1/contracts/" + sym).catch(() => null),
    ]);
    const mult = Number(m?.data?.multiplier) || 0;
    return bookDone(bookRows(d?.data?.bids, mult || 1), bookRows(d?.data?.asks, mult || 1), !mult);
  }
  throw new Error("unknown exchange");
}
function bookPath(o, p) { return String(p || "").split(".").filter(Boolean).reduce((x, k) => (x == null ? x : x[k]), o); }
function bookSafeUrl(u) {
  const x = new URL(u);
  const h = x.hostname.toLowerCase();
  if (x.protocol !== "https:" || x.port || x.username || x.password) throw new Error("custom exchange: only plain https URLs are allowed");
  if (h === "localhost" || h.endsWith(".local") || h.endsWith(".internal") || h.includes(":") || /^[0-9.]+$/.test(h) || !h.includes(".")) throw new Error("custom exchange: host not allowed");
  return x.toString();
}
// A user-defined exchange: URL template with {base} {symbol} (BTCUSDT) {dash} (BTC-USDT) {under} (BTC_USDT); dot-paths to the bids / asks arrays.
async function fetchCustomBook(cfg, c) {
  const url = bookSafeUrl(String(cfg.url || "").replace(/\{base\}/g, c).replace(/\{symbol\}/g, c + "USDT").replace(/\{dash\}/g, c + "-USDT").replace(/\{under\}/g, c + "_USDT"));
  const d = await bookJson(url, 4500);
  return bookDone(bookRows(bookPath(d, cfg.bids), cfg.mult), bookRows(bookPath(d, cfg.asks), cfg.mult));
}

const BOOK_ORDER = ["binance", "okx", "bitget", "bybit", "gate", "mexc", "kucoin"];
// The chosen exchange first; if it does not answer (blocked region, symbol not listed...) the others are asked together and the best one that answers is used.
async function fetchBookAuto(ex, c, perp) {
  const errs = [], msg = (e) => String((e && e.message) || e).slice(0, 48);
  if (BOOK_ORDER.includes(ex)) {
    try { const d = await fetchBook(ex, c, perp); d.used = ex; return d; } catch (e) { errs.push(ex + ": " + msg(e)); }
  }
  const rest = BOOK_ORDER.filter((x) => x !== ex);
  const res = await Promise.allSettled(rest.map((e) => fetchBook(e, c, perp)));
  for (let i = 0; i < res.length; i++) {
    if (res[i].status === "fulfilled") { const d = res[i].value; d.used = rest[i]; return d; }
    errs.push(rest[i] + ": " + msg(res[i].reason));
  }
  throw new Error(errs.join(" | ").slice(0, 300));
}
export { fetchBook, fetchBookAuto, fetchCustomBook };
