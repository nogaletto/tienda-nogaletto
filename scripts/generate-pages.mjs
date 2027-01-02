import fs from "node:fs";
import path from "node:path";

const SITE_URL = (process.env.SITE_URL || "https://nogaletto.ar").replace(/\/+$/, "");
const WHATSAPP_NUMBER = "5492994159772";
const ROOT = process.cwd();
const DIST = path.join(ROOT, "dist");
const STANDARD_ORDER = ["25g", "50g", "80g", "100g", "120g", "150g", "200g", "250g", "500g", "1kg", "2kg", "3kg", "5kg", "10kg", "15kg"];

function slugify(str) {
  return String(str || "")
    .toLowerCase()
    .normalize("NFD").replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, "-").replace(/(^-|-$)/g, "");
}

function escapeHtml(str) {
  if (str === null || str === undefined) return "";
  return String(str)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function fmt(n) {
  return "$" + Math.round(Number(n) || 0).toLocaleString("es-AR");
}

function parseSingleWV(text) {
  const s = String(text || "").toLowerCase().replace(",", ".");
  let m = s.match(/(\d+(?:\.\d+)?)\s*k(?:g|ilo|ilos)?\b/);
  if (m) return { type: "kg", amount: parseFloat(m[1]), suffix: "kg" };
  m = s.match(/(\d+(?:\.\d+)?)\s*g(?:r|rs|ramos)?\b/);
  if (m) return { type: "kg", amount: parseFloat(m[1]) / 1000, suffix: "kg" };
  m = s.match(/(\d+(?:\.\d+)?)\s*(?:l|lt|lts|litro|litros)\b/);
  if (m) return { type: "L", amount: parseFloat(m[1]), suffix: "L" };
  m = s.match(/(\d+(?:\.\d+)?)\s*(?:ml|cc)\b/);
  if (m) return { type: "L", amount: parseFloat(m[1]) / 1000, suffix: "L" };
  return null;
}

function parsePackMult(label) {
  const s = String(label || "").toLowerCase().trim();
  let m = s.match(/(?:pack|caja|bulto|bolsa|display)?\s*x\s*(\d+)\b/);
  if (m) return parseInt(m[1], 10);
  m = s.match(/^(\d+)\s*(?:frascos?|unidades?|un\.?|paquetes?|potes?|botellas?|cajas?|sobres?|latas?|bolsas?)\b/);
  if (m) return parseInt(m[1], 10);
  if (/\b(?:frasco|unidad|paquete|pote|botella|caja|sobre|lata)\b/.test(s)) return 1;
  return null;
}

function parseMeasure(label, productName) {
  const mult = parsePackMult(label);
  const direct = parseSingleWV(label);
  if (direct) {
    const qty = mult && mult > 1 ? mult : 1;
    return { type: direct.type, amount: direct.amount * qty, suffix: direct.suffix, packCount: qty > 1 ? qty : null };
  }
  if (mult) {
    const fromName = parseSingleWV(productName);
    if (fromName) {
      return { type: fromName.type, amount: fromName.amount * mult, suffix: fromName.suffix, packCount: mult > 1 ? mult : null };
    }
    return { type: "un", amount: mult, suffix: "u", packCount: mult > 1 ? mult : null };
  }
  return null;
}

function getUnitInfo(p, size, finalPrice) {
  const m = parseMeasure(size, p.name);
  if (!m || !m.amount || !(finalPrice > 0)) return null;
  const unitPrice = finalPrice / m.amount;
  const mainText = `${fmt(unitPrice)} / ${m.suffix}`;
  const fullText = m.packCount ? `${fmt(finalPrice / m.packCount)} c/u · ${mainText}` : mainText;
  return { ...m, unitPrice, mainText, fullText };
}

function getImages(p) {
  const imgs = (p.images || []).filter(Boolean);
  if (imgs.length) return imgs;
  return p.img ? [p.img] : [];
}

function getAvailableSizes(p) {
  if (!p.prices) return [];
  const valid = Object.keys(p.prices).filter(k => Number(p.prices[k]) > 0);
  const std = STANDARD_ORDER.filter(s => valid.includes(s));
  const custom = valid.filter(k => !STANDARD_ORDER.includes(k)).sort((a, b) => Number(p.prices[a]) - Number(p.prices[b]));
  return [...std, ...custom];
}

function getOfferPrice(p, basePrice) {
  const num = Number(basePrice) || 0;
  if (!p.onOffer || !p.offerPercent) return num;
  return Math.round((num * (1 - p.offerPercent / 100)) / 10) * 10;
}

function getSizeSavingsMap(p) {
  const sizes = getAvailableSizes(p);
  const byType = {};
  sizes.forEach(s => {
    const u = getUnitInfo(p, s, getOfferPrice(p, p.prices[s]));
    if (!u) return;
    if (!byType[u.type]) byType[u.type] = [];
    byType[u.type].push({ size: s, amount: u.amount, unitPrice: u.unitPrice });
  });
  const savings = {};
  Object.values(byType).forEach(list => {
    if (list.length < 2) return;
    list.sort((a, b) => a.amount - b.amount);
    const base = list[0].unitPrice;
    list.slice(1).forEach(it => {
      if (base > 0 && it.unitPrice < base) {
        const pct = Math.round(((base - it.unitPrice) / base) * 100);
        if (pct >= 3) savings[it.size] = pct;
      }
    });
  });
  return savings;
}

function getStockInfo(p, cfg) {
  if (p.stockIncoming) return { status: "incoming", label: "Próximo ingreso" };
  const entries = p.stock || [];
  const total = entries.reduce((a, s) => a + Number(s.qty || 0), 0);
  const isKg = entries.length > 0 && entries[0].unit === "kg";
  const threshold = isKg ? (cfg.lowStockThresholdKg ?? 1) : (cfg.lowStockThresholdUn ?? 3);
  if (total <= 0) return { status: "out", label: "Sin stock" };
  if (total < threshold) return { status: "low", label: "Últimas unidades" };
  return { status: "ok", label: "Disponible" };
}

function isOrderable(p, cfg) {
  if (p.visible === false) return false;
  const st = getStockInfo(p, cfg);
  return st.status !== "out" && st.status !== "incoming" && getAvailableSizes(p).length > 0;
}

function buildJsonLd(p, cat, cfg, url) {
  const images = getImages(p);
  const sizes = getAvailableSizes(p);
  const st = getStockInfo(p, cfg);
  let availability = "https://schema.org/OutOfStock";
  if (p.visible !== false) {
    if (st.status === "ok" || st.status === "low") availability = "https://schema.org/InStock";
    else if (st.status === "incoming") availability = "https://schema.org/PreOrder";
  }

  const finalPrices = sizes.map(s => getOfferPrice(p, p.prices[s]));
  const lowPrice = finalPrices.length ? Math.min(...finalPrices) : 0;
  const highPrice = finalPrices.length ? Math.max(...finalPrices) : 0;

  const schema = {
    "@context": "https://schema.org",
    "@type": "Product",
    name: p.name,
    description: p.description || `${p.name} — Nogaletto.`,
    brand: { "@type": "Brand", name: "Nogaletto" },
    category: cat ? cat.name : "Frutos secos",
    sku: `NG-${p.id}`,
    url
  };
  if (images.length) schema.image = images;
  if (finalPrices.length === 1) {
    schema.offers = { "@type": "Offer", priceCurrency: "ARS", price: lowPrice, availability, url };
  } else if (finalPrices.length > 1) {
    schema.offers = { "@type": "AggregateOffer", priceCurrency: "ARS", lowPrice, highPrice, offerCount: finalPrices.length, availability, url };
  }
  return JSON.stringify(schema).replace(/</g, "\\u003c");
}

function buildProductHtml(p, cat, cfg, relatedProducts) {
  const slug = p.slug;
  const canonicalUrl = `${SITE_URL}/p/${slug}/`;
  const images = getImages(p);
  const sizes = getAvailableSizes(p);
  const savingsMap = getSizeSavingsMap(p);
  const st = getStockInfo(p, cfg);
  const orderable = isOrderable(p, cfg);
  const shouldIndex = (p.visible !== false) && (!cat || cat.seoIndex !== false) && sizes.length > 0;
  const robots = shouldIndex ? "index, follow" : "noindex, follow";

  const minPrice = sizes.length ? Math.min(...sizes.map(s => getOfferPrice(p, p.prices[s]))) : 0;
  const locationText = cfg.storeLocation || "Argentina";
  const metaDesc = [
    p.description || `${p.name} disponible en Nogaletto.`,
    minPrice > 0 ? `Desde ${fmt(minPrice)}.` : "",
    `Pedí online por WhatsApp — ${locationText}.`
  ].filter(Boolean).join(" ").slice(0, 160);

  const ogImage = images[0] || "";
  const waNotify = `https://wa.me/${WHATSAPP_NUMBER}?text=${encodeURIComponent(`Hola Nogaletto! Quiero que me avisen cuando vuelva a ingresar: ${p.name}`)}`;

  const relatedHtml = relatedProducts.map(rp => {
    const rImg = getImages(rp)[0] || "";
    const rSizes = getAvailableSizes(rp);
    const rMin = rSizes.length ? Math.min(...rSizes.map(s => getOfferPrice(rp, rp.prices[s]))) : 0;
    return `
      <a class="rel-card" href="/p/${escapeHtml(rp.slug)}/">
        <div class="rel-thumb">
          ${rImg ? `<img src="${escapeHtml(rImg)}" alt="${escapeHtml(rp.name)}" loading="lazy" onerror="this.remove()">` : `<span>${escapeHtml(rp.emoji || "🌰")}</span>`}
        </div>
        <div class="rel-body">
          <div class="rel-name">${escapeHtml(rp.name)}</div>
          ${rMin > 0 ? `<div class="rel-price">Desde ${fmt(rMin)}</div>` : ""}
        </div>
      </a>`;
  }).join("");

  const staticSizesHtml = sizes.map((s, idx) => {
    const b = Number(p.prices[s]);
    const f = getOfferPrice(p, b);
    const u = getUnitInfo(p, s, f);
    const savePct = savingsMap[s];
    return `
      <div class="size-row ${idx === 0 ? "active" : ""}" data-idx="${idx}" onclick="selectSize(${idx})">
        <div class="size-row-left">
          <span class="size-radio"></span>
          <span>${escapeHtml(s)}</span>
          ${savePct ? `<span class="badge badge-save">Ahorrás ${savePct}%</span>` : ""}
        </div>
        <div class="size-row-right">
          <div class="size-row-price">${p.onOffer && p.offerPercent ? `<del>${fmt(b)}</del><span class="offer-val">${fmt(f)}</span>` : fmt(f)}</div>
          ${u ? `<div class="size-unit-sub">${escapeHtml(u.fullText)}</div>` : ""}
        </div>
      </div>`;
  }).join("");

  return `<!DOCTYPE html>
<html lang="es">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0, viewport-fit=cover">
<meta name="theme-color" content="#FFFFFF">
<title>${escapeHtml(p.name)} | Nogaletto</title>
<meta name="description" content="${escapeHtml(metaDesc)}">
<meta name="robots" content="${robots}">
<link rel="canonical" href="${escapeHtml(canonicalUrl)}">
<meta property="og:type" content="product">
<meta property="og:site_name" content="Nogaletto">
<meta property="og:title" content="${escapeHtml(p.name)}${minPrice > 0 ? ` — Desde ${fmt(minPrice)}` : ""} | Nogaletto">
<meta property="og:description" content="${escapeHtml(metaDesc)}">
<meta property="og:url" content="${escapeHtml(canonicalUrl)}">
${ogImage ? `<meta property="og:image" content="${escapeHtml(ogImage)}">` : ""}
<meta name="twitter:card" content="${ogImage ? "summary_large_image" : "summary"}">
<script type="application/ld+json">${buildJsonLd(p, cat, cfg, canonicalUrl)}</script>
<link href="https://fonts.googleapis.com/css2?family=Playfair+Display:wght@700;900&family=DM+Sans:wght@400;500;600;700&display=swap" rel="stylesheet">
<style>
  :root {
    --sand:#F0F3F1; --sand2:#D2DCD6; --bark:#1E2421; --bark2:#3A443F;
    --amber:#1E7E45; --amber2:#FFFFFF; --cream:#F6F7F5; --surface:#FFFFFF;
    --muted:#68736D; --border:#E5EAE7; --green:#1E7E45; --green-bg:#EAF6EE;
    --red:#D93829; --red-bg:#FDECEB; --wa:#25D366; --wa-dark:#128C7E;
    --ml-yellow:#FFE600; --ml-text:#2D3277;
  }
  * { margin:0; padding:0; box-sizing:border-box; -webkit-tap-highlight-color:transparent; }
  body { font-family:'DM Sans',sans-serif; background:var(--cream); color:var(--bark); min-height:100vh; padding-bottom:112px; }

  .topbar {
    position:sticky; top:0; z-index:90;
    background:var(--surface); color:var(--bark); border-bottom:1px solid var(--border);
    padding:10px 14px; display:flex; align-items:center; justify-content:space-between; gap:10px;
  }
  .back-btn {
    color:var(--bark); text-decoration:none; font-size:0.85rem; font-weight:700;
    background:var(--sand); padding:8px 13px; border-radius:50px;
    display:inline-flex; align-items:center; gap:6px;
  }
  .back-btn:hover { background:var(--border); }
  .share-btn {
    border:1px solid var(--border); background:var(--surface); color:var(--bark);
    border-radius:50px; padding:8px 12px; font-family:inherit; font-size:0.82rem; font-weight:600; cursor:pointer;
  }

  .wrap { max-width:920px; margin:0 auto; padding:16px 14px 28px; }
  .product-grid { display:grid; grid-template-columns:1fr; gap:18px; }
  @media (min-width:740px) {
    .product-grid { grid-template-columns: 380px 1fr; align-items:start; gap:26px; }
  }

  .gallery-box {
    position:relative; width:100%; aspect-ratio:1/1;
    background:var(--sand); border-radius:18px; overflow:hidden;
    display:flex; align-items:center; justify-content:center; font-size:4.5rem;
    border:1px solid var(--border);
  }
  .gallery-box img { width:100%; height:100%; object-fit:cover; display:block; }
  .g-nav {
    position:absolute; top:50%; transform:translateY(-50%); width:36px; height:36px;
    border-radius:50%; border:none; background:rgba(0,0,0,0.48); color:#fff;
    font-size:1.3rem; cursor:pointer; display:flex; align-items:center; justify-content:center;
  }
  .g-nav.prev { left:10px; } .g-nav.next { right:10px; }
  .g-dots { position:absolute; bottom:10px; left:0; right:0; display:flex; justify-content:center; gap:6px; }
  .g-dot { width:8px; height:8px; border-radius:50%; background:rgba(255,255,255,0.55); cursor:pointer; }
  .g-dot.active { background:#fff; transform:scale(1.2); }

  .info-card { background:var(--surface); border:1px solid var(--border); border-radius:18px; padding:18px; }
  .crumb { font-size:0.78rem; color:var(--muted); margin-bottom:8px; }
  .crumb a { color:var(--bark2); text-decoration:none; font-weight:600; }
  .badges { display:flex; flex-wrap:wrap; gap:6px; margin-bottom:8px; }
  .badge { font-size:0.71rem; font-weight:700; padding:3px 8px; border-radius:6px; }
  .badge-offer { background:var(--red-bg); color:var(--red); }
  .badge-low { background:#FFF4E0; color:#B45309; }
  .badge-out { background:#EFEFEF; color:#666; }
  .badge-incoming { background:#E3F2FD; color:#1565C0; }
  .badge-save { background:var(--green-bg); color:var(--green); font-size:0.68rem; }

  h1 { font-family:'Playfair Display',serif; font-size:1.55rem; line-height:1.18; margin-bottom:8px; color:var(--bark); }
  .desc { font-size:0.92rem; color:var(--muted); line-height:1.5; margin-bottom:14px; }
  .nutrition {
    background:var(--cream); border:1px solid var(--border); border-radius:12px;
    padding:10px 12px; font-size:0.82rem; color:var(--bark2); margin-bottom:16px;
  }
  .nutrition summary { cursor:pointer; font-weight:700; color:var(--green); }
  .nutrition p { margin-top:6px; line-height:1.45; }

  .sec-label { font-size:0.78rem; font-weight:700; text-transform:uppercase; letter-spacing:0.5px; color:var(--muted); margin-bottom:8px; }
  .size-options { display:flex; flex-direction:column; gap:8px; margin-bottom:14px; }
  .size-row {
    display:flex; align-items:center; justify-content:space-between; gap:10px;
    padding:11px 14px; background:var(--cream); border:1.5px solid var(--border);
    border-radius:12px; cursor:pointer;
  }
  .size-row.active { border-color:var(--green); background:var(--green-bg); }
  .size-row-left { display:flex; align-items:center; gap:9px; font-weight:600; font-size:0.94rem; flex-wrap:wrap; }
  .size-radio { width:18px; height:18px; border-radius:50%; border:2px solid var(--sand2); display:flex; align-items:center; justify-content:center; flex-shrink:0; }
  .size-row.active .size-radio { border-color:var(--amber); }
  .size-row.active .size-radio::after { content:''; width:10px; height:10px; border-radius:50%; background:var(--amber); }
  .size-row-right { text-align:right; flex-shrink:0; }
  .size-row-price { font-weight:700; font-size:0.98rem; }
  .size-row-price del { font-weight:400; font-size:0.78rem; color:var(--muted); margin-right:6px; }
  .size-row-price .offer-val { color:var(--red); }
  .size-unit-sub { font-size:0.71rem; color:var(--muted); margin-top:2px; }

  .buy-row { display:flex; gap:10px; align-items:center; }
  .qty-stepper { display:flex; align-items:center; background:var(--sand); border-radius:12px; height:48px; }
  .qty-stepper button { width:40px; height:48px; border:none; background:transparent; font-size:1.3rem; font-weight:700; color:var(--bark); cursor:pointer; }
  .qty-stepper span { min-width:26px; text-align:center; font-weight:700; font-size:1rem; }
  .add-primary {
    flex:1; height:48px; border:none; border-radius:12px;
    background:var(--green); color:#fff; font-family:inherit;
    font-size:0.95rem; font-weight:700; cursor:pointer;
    display:flex; align-items:center; justify-content:space-between; padding:0 16px;
  }
  .add-primary:hover { background:#156235; }

  .quick-wa-btn {
    margin-top:10px; width:100%; height:44px; border:1.5px solid var(--wa);
    border-radius:12px; background:var(--green-bg); color:var(--wa-dark);
    font-family:inherit; font-size:0.9rem; font-weight:700; cursor:pointer;
    display:flex; align-items:center; justify-content:center; gap:8px;
  }
  .quick-wa-btn:hover { background:#d7f2db; }

  .ml-full-btn {
    margin-top:10px; display:flex; align-items:center; justify-content:center; gap:8px;
    width:100%; padding:11px 14px; border-radius:12px;
    background:var(--ml-yellow); color:var(--ml-text); text-decoration:none;
    font-weight:700; font-size:0.86rem; border:1px solid #E5CE00;
  }

  .out-box { background:#F7F3EC; border:1.5px dashed var(--sand2); border-radius:14px; padding:14px; text-align:center; }
  .out-box p { font-size:0.9rem; color:var(--bark2); margin-bottom:10px; font-weight:600; }
  .wa-notify-btn {
    display:inline-flex; align-items:center; justify-content:center; gap:8px;
    width:100%; padding:13px 16px; border-radius:12px; background:var(--wa);
    color:#fff; text-decoration:none; font-weight:700; font-size:0.92rem;
  }

  .continue-link { display:block; text-align:center; margin-top:14px; font-size:0.84rem; color:var(--bark2); font-weight:600; text-decoration:none; }

  .related-sec { margin-top:30px; }
  .related-sec h2 { font-family:'Playfair Display',serif; font-size:1.18rem; margin-bottom:12px; }
  .rel-grid { display:grid; grid-template-columns:repeat(auto-fill, minmax(150px, 1fr)); gap:12px; }
  .rel-card { background:var(--surface); border:1px solid var(--border); border-radius:14px; overflow:hidden; text-decoration:none; color:inherit; display:flex; flex-direction:column; }
  .rel-thumb { width:100%; aspect-ratio:1/1; background:var(--sand); display:flex; align-items:center; justify-content:center; font-size:2rem; overflow:hidden; }
  .rel-thumb img { width:100%; height:100%; object-fit:cover; }
  .rel-body { padding:9px 10px; display:flex; flex-direction:column; gap:4px; flex:1; }
  .rel-name { font-size:0.82rem; font-weight:700; line-height:1.22; }
  .rel-price { font-size:0.82rem; color:var(--amber); font-weight:700; margin-top:auto; }

  /* BOTTOM BAR & DRAWER */
  .bottom-cart-wrap {
    position:fixed; left:0; right:0; bottom:0; z-index:120;
    padding:8px 14px calc(10px + env(safe-area-inset-bottom));
    background:linear-gradient(to top, rgba(246,247,245,1) 70%, rgba(246,247,245,0));
    pointer-events:none; transform:translateY(120%); transition:transform 0.25s ease;
  }
  .bottom-cart-wrap.visible { transform:translateY(0); pointer-events:auto; }
  .bottom-cart-inner { max-width:540px; margin:0 auto; background:var(--green); border-radius:16px; overflow:hidden; box-shadow:0 8px 26px rgba(21,98,53,0.34); }
  .bottom-ship-strip { background:#156235; color:#E7F7ED; font-size:0.74rem; padding:6px 14px; text-align:center; }
  .bottom-ship-strip.unlocked { background:#104E2A; color:#fff; font-weight:600; }
  .ship-bar-track { height:3px; background:rgba(255,255,255,0.22); border-radius:4px; margin-top:4px; overflow:hidden; }
  .ship-bar-fill { height:100%; background:#A7F3C0; width:0%; transition:width 0.3s ease; }
  .bottom-cart-btn { width:100%; background:transparent; border:none; color:#fff; padding:13px 16px; display:flex; align-items:center; justify-content:space-between; font-family:inherit; cursor:pointer; }
  .bottom-cart-left { display:flex; align-items:center; gap:10px; }
  .bottom-cart-badge { background:rgba(255,255,255,0.2); color:#fff; min-width:26px; height:26px; padding:0 7px; border-radius:8px; font-size:0.84rem; font-weight:700; display:flex; align-items:center; justify-content:center; }
  .bottom-cart-label { font-size:0.96rem; font-weight:700; }
  .bottom-cart-total { font-size:1rem; font-weight:700; color:var(--amber2); }

  .backdrop { position:fixed; inset:0; background:rgba(26,18,10,0.56); z-index:200; opacity:0; pointer-events:none; transition:opacity 0.22s; }
  .backdrop.open { opacity:1; pointer-events:auto; }
  .sheet {
    position:fixed; left:0; right:0; bottom:0; z-index:210; background:var(--cream);
    border-radius:22px 22px 0 0; max-height:88vh; max-height:min(88dvh, calc(100% - 24px)); display:flex; flex-direction:column;
    transform:translateY(105%); transition:transform 0.28s ease; overflow:hidden;
  }
  .sheet.open { transform:translateY(0); }
  @media (min-width:720px) {
    .sheet { left:auto; top:0; bottom:0; width:430px; max-height:100vh; border-radius:0; transform:translateX(105%); }
    .sheet.open { transform:translateX(0); }
  }
  .sheet-header { padding:14px 18px; display:flex; align-items:center; justify-content:space-between; border-bottom:1px solid var(--border); }
  .sheet-header h2 { font-family:'Playfair Display',serif; font-size:1.18rem; }
  .icon-close { width:36px; height:36px; border-radius:50%; border:none; background:var(--bark); color:var(--sand); font-weight:700; cursor:pointer; display:flex; align-items:center; justify-content:center; }
  .sheet-body { overflow-y:auto; flex:1; padding:14px 16px 24px; }
  .cart-list { display:flex; flex-direction:column; gap:10px; margin-bottom:14px; }
  .cart-row { background:var(--surface); border:1px solid var(--border); border-radius:12px; padding:10px; display:flex; align-items:center; gap:10px; }
  .cart-thumb { width:46px; height:46px; border-radius:8px; background:var(--sand); overflow:hidden; flex-shrink:0; display:flex; align-items:center; justify-content:center; }
  .cart-thumb img { width:100%; height:100%; object-fit:cover; }
  .cart-row-info { flex:1; min-width:0; }
  .cart-row-name { font-size:0.86rem; font-weight:700; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
  .cart-row-meta { font-size:0.76rem; color:var(--muted); }
  .cart-row-sub { font-size:0.84rem; font-weight:700; color:var(--amber); }
  .mini-stepper { display:inline-flex; align-items:center; background:var(--sand); border-radius:9px; height:32px; }
  .mini-stepper button { width:28px; height:32px; border:none; background:transparent; font-weight:700; cursor:pointer; }
  .mini-stepper span { min-width:20px; text-align:center; font-size:0.84rem; font-weight:700; }

  .upsell-box { background:var(--green-bg); border:1px dashed var(--green); border-radius:13px; padding:10px 11px; margin-bottom:12px; }
  .upsell-title { font-size:0.78rem; font-weight:700; color:var(--bark2); margin-bottom:8px; }
  .upsell-strip { display:flex; gap:8px; overflow-x:auto; scrollbar-width:none; }
  .upsell-strip::-webkit-scrollbar { display:none; }
  .upsell-item { flex:0 0 176px; background:var(--surface); border:1px solid var(--border); border-radius:10px; padding:7px; display:flex; align-items:center; gap:8px; }
  .upsell-thumb { width:40px; height:40px; border-radius:7px; background:var(--sand); overflow:hidden; flex-shrink:0; display:flex; align-items:center; justify-content:center; }
  .upsell-thumb img { width:100%; height:100%; object-fit:cover; }
  .upsell-info { flex:1; min-width:0; }
  .upsell-name { font-size:0.74rem; font-weight:700; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
  .upsell-meta { font-size:0.7rem; color:var(--muted); }
  .upsell-add { width:28px; height:28px; border-radius:50%; border:none; background:var(--green); color:#fff; font-size:1.1rem; font-weight:700; cursor:pointer; flex-shrink:0; display:flex; align-items:center; justify-content:center; }

  .checkout-block { background:var(--surface); border:1px solid var(--border); border-radius:14px; padding:13px; margin-bottom:12px; }
  .checkout-block h3 { font-size:0.84rem; font-weight:700; color:var(--bark2); margin-bottom:9px; }
  .segmented { display:grid; grid-template-columns:1fr 1fr; background:var(--sand); padding:4px; border-radius:11px; gap:4px; margin-bottom:10px; }
  .seg-btn { border:none; background:transparent; border-radius:8px; padding:9px 8px; font-family:inherit; font-size:0.82rem; font-weight:600; color:var(--bark2); cursor:pointer; }
  .seg-btn.active { background:var(--surface); color:var(--bark); box-shadow:0 2px 6px rgba(59,42,26,0.1); }
  .pickup-note { background:var(--green-bg); color:var(--green); font-size:0.8rem; padding:9px 11px; border-radius:9px; line-height:1.35; }
  .ship-note-box { background:#FFF4E0; color:#8A5A00; font-size:0.8rem; padding:9px 11px; border-radius:9px; margin-bottom:10px; line-height:1.35; }
  .ship-note-box.ok { background:var(--green-bg); color:var(--green); font-weight:600; }
  .field { width:100%; padding:10px 12px; border:1.5px solid var(--border); border-radius:10px; font-family:inherit; font-size:0.9rem; background:var(--cream); outline:none; margin-bottom:8px; }
  .field:last-child { margin-bottom:0; }
  .alias-row { display:flex; align-items:center; justify-content:space-between; gap:8px; background:var(--sand); padding:9px 12px; border-radius:10px; font-size:0.84rem; margin-top:8px; }
  .copy-alias-btn { border:none; background:var(--green); color:#fff; border-radius:8px; padding:6px 10px; font-family:inherit; font-size:0.76rem; font-weight:700; cursor:pointer; }
  .cart-footer { padding:12px 16px calc(14px + env(safe-area-inset-bottom)); background:var(--surface); border-top:1px solid var(--border); }
  .summary-row { display:flex; justify-content:space-between; align-items:center; margin-bottom:10px; }
  .summary-total { font-size:1.3rem; font-weight:700; }
  .wa-submit-btn { width:100%; height:50px; border:none; border-radius:13px; background:var(--wa); color:#fff; font-family:inherit; font-size:0.98rem; font-weight:700; cursor:pointer; display:flex; align-items:center; justify-content:center; gap:10px; }

  .toast {
    position:fixed; left:50%; bottom:94px; transform:translateX(-50%) translateY(20px);
    background:rgba(34,24,15,0.94); color:#fff; padding:9px 16px; border-radius:50px;
    font-size:0.82rem; font-weight:600; z-index:300; opacity:0; pointer-events:none; transition:opacity 0.2s, transform 0.2s;
  }
  .toast.show { opacity:1; transform:translateX(-50%) translateY(0); }
</style>
</head>
<body>

<header class="topbar">
  <a class="back-btn" href="/">← Ver todo el catálogo</a>
  <button class="share-btn" onclick="shareThisPage()">🔗 Compartir</button>
</header>

<main class="wrap">
  <div class="product-grid">
    <div class="gallery-box" id="galleryBox">
      ${images.length
        ? `<img id="mainImg" src="${escapeHtml(images[0])}" alt="${escapeHtml(p.name)}" onerror="this.remove()">`
        : `<span>${escapeHtml(p.emoji || "🌰")}</span>`
      }
      ${images.length > 1 ? `
        <button class="g-nav prev" onclick="stepImg(-1)" aria-label="Foto anterior">‹</button>
        <button class="g-nav next" onclick="stepImg(1)" aria-label="Foto siguiente">›</button>
        <div class="g-dots" id="gDots">${images.map((_, i) => `<span class="g-dot ${i === 0 ? "active" : ""}" onclick="setImg(${i})"></span>`).join("")}</div>
      ` : ""}
    </div>

    <div class="info-card">
      <div class="crumb"><a href="/">Nogaletto</a> · ${escapeHtml(cat ? cat.name : "Catálogo")}</div>
      <div class="badges" id="liveBadges">
        ${orderable && p.onOffer && p.offerPercent ? `<span class="badge badge-offer">-${p.offerPercent}% OFF</span>` : ""}
        ${p.visible !== false && st.status === "low" ? `<span class="badge badge-low">Últimas unidades</span>` : ""}
        ${!orderable && st.status === "incoming" ? `<span class="badge badge-incoming">🚚 Próximo ingreso</span>` : ""}
        ${!orderable && st.status !== "incoming" ? `<span class="badge badge-out">Sin stock por el momento</span>` : ""}
      </div>
      <h1>${escapeHtml(p.name)}</h1>
      ${p.description ? `<p class="desc">${escapeHtml(p.description)}</p>` : ""}
      ${p.nutrition ? `<details class="nutrition"><summary>ⓘ Información nutricional</summary><p>${escapeHtml(p.nutrition)}</p></details>` : ""}

      <div id="purchaseZone">
        ${orderable ? `
          <div class="sec-label">Elegí presentación</div>
          <div class="size-options" id="sizeOptions">${staticSizesHtml}</div>
          <div class="buy-row">
            <div class="qty-stepper">
              <button onclick="stepQty(-1)" aria-label="Menos">−</button>
              <span id="qtyNum">1</span>
              <button onclick="stepQty(1)" aria-label="Más">+</button>
            </div>
            <button class="add-primary" onclick="addCurrentToCart()">
              <span>Agregar al pedido</span>
              <span id="addBtnTotal">${sizes.length ? fmt(getOfferPrice(p, p.prices[sizes[0]])) : ""}</span>
            </button>
          </div>
          <button class="quick-wa-btn" onclick="quickOrderNow()">⚡ Pedir directo por WhatsApp</button>
        ` : `
          <div class="out-box">
            <p>${st.status === "incoming" ? "🚚 Este producto está en camino." : "Este producto está sin stock por el momento."}</p>
            <a class="wa-notify-btn" href="${waNotify}" target="_blank" rel="noopener">💬 Avisame por WhatsApp cuando ingrese</a>
          </div>
        `}
        ${p.mlUrl ? `<a class="ml-full-btn" id="mlBtn" href="${escapeHtml(p.mlUrl)}" target="_blank" rel="noopener">⚡ Comprar con envío Full (Mercado Libre)</a>` : ""}
      </div>
      <a class="continue-link" href="/">← Seguir viendo más productos de Nogaletto</a>
    </div>
  </div>

  ${relatedHtml ? `
    <section class="related-sec">
      <h2>También te puede interesar</h2>
      <div class="rel-grid">${relatedHtml}</div>
    </section>
  ` : ""}
</main>

<div class="bottom-cart-wrap" id="bottomCartWrap">
  <div class="bottom-cart-inner">
    <div class="bottom-ship-strip" id="bottomShipStrip" style="display:none;">
      <div id="bottomShipText"></div>
      <div class="ship-bar-track" id="bottomShipTrack"><div class="ship-bar-fill" id="bottomShipFill"></div></div>
    </div>
    <button class="bottom-cart-btn" onclick="openCart()">
      <span class="bottom-cart-left">
        <span class="bottom-cart-badge" id="bottomCartCount">0</span>
        <span class="bottom-cart-label">Ver mi pedido</span>
      </span>
      <span class="bottom-cart-total" id="bottomCartTotal">$0</span>
    </button>
  </div>
</div>

<div class="backdrop" id="backdrop" onclick="closeCart()"></div>
<div class="sheet" id="cartSheet">
  <div class="sheet-header">
    <h2>Tu pedido</h2>
    <button class="icon-close" onclick="closeCart()">✕</button>
  </div>
  <div class="sheet-body" id="cartBody"></div>
  <div class="cart-footer" id="cartFooter" style="display:none;">
    <div class="summary-row">
      <span style="color:var(--muted); font-size:0.86rem;">Total del pedido</span>
      <span class="summary-total" id="drawerTotal">$0</span>
    </div>
    <button class="wa-submit-btn" onclick="sendWhatsApp()">Enviar pedido por WhatsApp</button>
  </div>
</div>
<div class="toast" id="toast"></div>

<script>
const PRODUCT_ID = ${Number(p.id)};
const WHATSAPP_NUMBER = "${WHATSAPP_NUMBER}";
const STORE_NAME = "Nogaletto";
const STANDARD_ORDER = ${JSON.stringify(STANDARD_ORDER)};

let PRODUCTS = [];
let SITE_CONFIG = ${JSON.stringify(cfg).replace(/</g, "\\u003c")};
let currentProduct = ${JSON.stringify(p).replace(/</g, "\\u003c")};
let cart = {};
let customer = { name: "", deliveryMode: "delivery", address: "", notes: "", payMethod: "efectivo", localCode: "" };
let selectedSizeIdx = 0;
let qty = 1;
let imgIdx = 0;

function escapeHtml(s){ return String(s ?? "").replaceAll("&","&amp;").replaceAll("<","&lt;").replaceAll(">","&gt;").replaceAll('"',"&quot;").replaceAll("'","&#39;"); }
function fmt(n){ return "$" + Math.round(Number(n) || 0).toLocaleString("es-AR"); }
function showToast(m){ const t=document.getElementById("toast"); t.textContent=m; t.classList.add("show"); clearTimeout(showToast._t); showToast._t=setTimeout(()=>t.classList.remove("show"),2000); }

function parseSingleWV(text){
  const s = String(text || "").toLowerCase().replace(",", ".");
  let m = s.match(/(\\d+(?:\\.\\d+)?)\\s*k(?:g|ilo|ilos)?\\b/);
  if(m) return { type:"kg", amount:parseFloat(m[1]), suffix:"kg" };
  m = s.match(/(\\d+(?:\\.\\d+)?)\\s*g(?:r|rs|ramos)?\\b/);
  if(m) return { type:"kg", amount:parseFloat(m[1])/1000, suffix:"kg" };
  m = s.match(/(\\d+(?:\\.\\d+)?)\\s*(?:l|lt|lts|litro|litros)\\b/);
  if(m) return { type:"L", amount:parseFloat(m[1]), suffix:"L" };
  m = s.match(/(\\d+(?:\\.\\d+)?)\\s*(?:ml|cc)\\b/);
  if(m) return { type:"L", amount:parseFloat(m[1])/1000, suffix:"L" };
  return null;
}
function parsePackMult(label){
  const s = String(label || "").toLowerCase().trim();
  let m = s.match(/(?:pack|caja|bulto|bolsa|display)?\\s*x\\s*(\\d+)\\b/);
  if(m) return parseInt(m[1], 10);
  m = s.match(/^(\\d+)\\s*(?:frascos?|unidades?|un\\.?|paquetes?|potes?|botellas?|cajas?|sobres?|latas?|bolsas?)\\b/);
  if(m) return parseInt(m[1], 10);
  if(/\\b(?:frasco|unidad|paquete|pote|botella|caja|sobre|lata)\\b/.test(s)) return 1;
  return null;
}
function parseMeasure(label, productName){
  const mult = parsePackMult(label);
  const direct = parseSingleWV(label);
  if(direct){ const q = mult && mult > 1 ? mult : 1; return { type:direct.type, amount:direct.amount*q, suffix:direct.suffix, packCount:q>1?q:null }; }
  if(mult){
    const fn = parseSingleWV(productName);
    if(fn) return { type:fn.type, amount:fn.amount*mult, suffix:fn.suffix, packCount:mult>1?mult:null };
    return { type:"un", amount:mult, suffix:"u", packCount:mult>1?mult:null };
  }
  return null;
}
function getUnitInfo(p, size, finalPrice){
  const m = parseMeasure(size, p.name);
  if(!m || !m.amount || !(finalPrice > 0)) return null;
  const up = finalPrice / m.amount;
  const mainText = fmt(up) + " / " + m.suffix;
  const fullText = m.packCount ? fmt(finalPrice / m.packCount) + " c/u · " + mainText : mainText;
  return { ...m, unitPrice: up, mainText, fullText };
}
function getSizeSavingsMap(p){
  const sizes = getSizes(p);
  const byType = {};
  sizes.forEach(s => {
    const u = getUnitInfo(p, s, getOfferPrice(p, p.prices[s]));
    if(!u) return;
    if(!byType[u.type]) byType[u.type] = [];
    byType[u.type].push({ size:s, amount:u.amount, unitPrice:u.unitPrice });
  });
  const map = {};
  Object.values(byType).forEach(list => {
    if(list.length < 2) return;
    list.sort((a,b)=>a.amount - b.amount);
    const base = list[0].unitPrice;
    list.slice(1).forEach(it => {
      if(base > 0 && it.unitPrice < base){
        const pct = Math.round(((base - it.unitPrice)/base)*100);
        if(pct >= 3) map[it.size] = pct;
      }
    });
  });
  return map;
}

function getImages(p){ const imgs=(p.images||[]).filter(Boolean); return imgs.length ? imgs : (p.img ? [p.img] : []); }
function getSizes(p){
  if(!p.prices) return [];
  const valid = Object.keys(p.prices).filter(k => Number(p.prices[k]) > 0);
  const std = STANDARD_ORDER.filter(s => valid.includes(s));
  const custom = valid.filter(k => !STANDARD_ORDER.includes(k)).sort((a,b)=>Number(p.prices[a])-Number(p.prices[b]));
  return [...std, ...custom];
}
function getOfferPrice(p, base){
  const n = Number(base) || 0;
  if(!p.onOffer || !p.offerPercent) return n;
  return Math.round((n * (1 - p.offerPercent / 100)) / 10) * 10;
}
function getStockInfo(p){
  if(p.stockIncoming) return { status:"incoming" };
  const entries = p.stock || [];
  const total = entries.reduce((a,s)=>a+Number(s.qty||0), 0);
  const isKg = entries.length > 0 && entries[0].unit === "kg";
  const th = isKg ? (SITE_CONFIG.lowStockThresholdKg ?? 1) : (SITE_CONFIG.lowStockThresholdUn ?? 3);
  if(total <= 0) return { status:"out" };
  if(total < th) return { status:"low" };
  return { status:"ok" };
}
function isOrderable(p){
  if(p.visible === false) return false;
  const st = getStockInfo(p);
  return st.status !== "out" && st.status !== "incoming" && getSizes(p).length > 0;
}

function stepImg(d){ const imgs=getImages(currentProduct); if(!imgs.length) return; imgIdx=(imgIdx+d+imgs.length)%imgs.length; renderGallery(); }
function setImg(i){ imgIdx=i; renderGallery(); }
function renderGallery(){
  const imgs = getImages(currentProduct);
  const mainImg = document.getElementById("mainImg");
  if(mainImg && imgs[imgIdx]) mainImg.src = imgs[imgIdx];
  document.querySelectorAll(".g-dot").forEach((el,i)=>el.classList.toggle("active", i===imgIdx));
}

function selectSize(idx){ selectedSizeIdx = idx; renderLivePurchase(); }
function stepQty(d){ qty = Math.max(1, qty + d); renderLivePurchase(); }

function renderLivePurchase(){
  const p = currentProduct;
  const sizes = getSizes(p);
  const savings = getSizeSavingsMap(p);
  const orderable = isOrderable(p);
  const st = getStockInfo(p);
  const badges = [];
  if(orderable && p.onOffer && p.offerPercent) badges.push('<span class="badge badge-offer">-' + p.offerPercent + '% OFF</span>');
  if(p.visible !== false && st.status === "low") badges.push('<span class="badge badge-low">Últimas unidades</span>');
  if(!orderable && st.status === "incoming") badges.push('<span class="badge badge-incoming">🚚 Próximo ingreso</span>');
  if(!orderable && st.status !== "incoming") badges.push('<span class="badge badge-out">Sin stock por el momento</span>');
  document.getElementById("liveBadges").innerHTML = badges.join("");

  const zone = document.getElementById("purchaseZone");
  if(!orderable){
    const waUrl = "https://wa.me/" + WHATSAPP_NUMBER + "?text=" + encodeURIComponent("Hola Nogaletto! Quiero que me avisen cuando vuelva a ingresar: " + p.name);
    zone.innerHTML = '<div class="out-box"><p>' + (st.status==="incoming" ? "🚚 Este producto está en camino." : "Este producto está sin stock por el momento.") + '</p><a class="wa-notify-btn" href="' + waUrl + '" target="_blank" rel="noopener">💬 Avisame por WhatsApp cuando ingrese</a></div>' +
      (p.mlUrl ? '<a class="ml-full-btn" href="' + escapeHtml(p.mlUrl) + '" target="_blank" rel="noopener">⚡ Comprar con envío Full (Mercado Libre)</a>' : '');
    return;
  }

  selectedSizeIdx = Math.min(selectedSizeIdx, sizes.length - 1);
  const selSize = sizes[selectedSizeIdx];
  const lineTotal = getOfferPrice(p, p.prices[selSize]) * qty;

  const sizesHtml = sizes.map((s, idx) => {
    const b = Number(p.prices[s]);
    const f = getOfferPrice(p, b);
    const u = getUnitInfo(p, s, f);
    const sv = savings[s];
    return '<div class="size-row ' + (idx===selectedSizeIdx ? 'active' : '') + '" onclick="selectSize(' + idx + ')">' +
      '<div class="size-row-left"><span class="size-radio"></span><span>' + escapeHtml(s) + '</span>' + (sv ? '<span class="badge badge-save">Ahorrás ' + sv + '%</span>' : '') + '</div>' +
      '<div class="size-row-right"><div class="size-row-price">' + (p.onOffer && p.offerPercent ? '<del>' + fmt(b) + '</del><span class="offer-val">' + fmt(f) + '</span>' : fmt(f)) + '</div>' + (u ? '<div class="size-unit-sub">' + escapeHtml(u.fullText) + '</div>' : '') + '</div></div>';
  }).join("");

  zone.innerHTML = '<div class="sec-label">Elegí presentación</div><div class="size-options">' + sizesHtml + '</div>' +
    '<div class="buy-row"><div class="qty-stepper"><button onclick="stepQty(-1)">−</button><span>' + qty + '</span><button onclick="stepQty(1)">+</button></div>' +
    '<button class="add-primary" onclick="addCurrentToCart()"><span>Agregar al pedido</span><span>' + fmt(lineTotal) + '</span></button></div>' +
    '<button class="quick-wa-btn" onclick="quickOrderNow()">⚡ Pedir directo por WhatsApp</button>' +
    (p.mlUrl ? '<a class="ml-full-btn" href="' + escapeHtml(p.mlUrl) + '" target="_blank" rel="noopener">⚡ Comprar con envío Full (Mercado Libre)</a>' : '');
}

function saveCart(){ try { localStorage.setItem("nogaletto_cart_v2", JSON.stringify(cart)); } catch(e){} }
function saveLastOrder(){ try { const items = Object.values(cart); if(items.length) localStorage.setItem("nogaletto_last_order_v1", JSON.stringify({ items, savedAt: Date.now() })); } catch(e){} }
function loadCart(){
  try {
    const raw = JSON.parse(localStorage.getItem("nogaletto_cart_v2") || "{}");
    cart = {};
    Object.entries(raw).forEach(([k, item]) => {
      const p = PRODUCTS.find(x => x.id === item.id) || (item.id === currentProduct.id ? currentProduct : null);
      if(p && p.prices && Number(p.prices[item.size]) > 0 && item.qty > 0) cart[k] = item;
    });
  } catch(e){ cart = {}; }
}
function loadCustomer(){
  try {
    const s = JSON.parse(localStorage.getItem("nogaletto_customer_v1") || "{}");
    if(s.name) customer.name = s.name;
    if(s.deliveryMode === "pickup" || s.deliveryMode === "delivery") customer.deliveryMode = s.deliveryMode;
    if(s.address) customer.address = s.address;
    if(s.payMethod === "transferencia" || s.payMethod === "efectivo") customer.payMethod = s.payMethod;
  } catch(e){}
}
function saveCustomer(){
  try { localStorage.setItem("nogaletto_customer_v1", JSON.stringify({ name:customer.name, deliveryMode:customer.deliveryMode, address:customer.address, payMethod:customer.payMethod })); } catch(e){}
}

function addCurrentToCart(){
  const sizes = getSizes(currentProduct);
  const size = sizes[selectedSizeIdx];
  if(!size) return;
  const key = currentProduct.id + "__" + size;
  if(!cart[key]) cart[key] = { id: currentProduct.id, size, qty: 0 };
  cart[key].qty += qty;
  saveCart();
  updateBottomBar();
  showToast("Sumado: " + qty + " × " + currentProduct.name + " (" + size + ")");
}

function quickOrderNow(){
  const sizes = getSizes(currentProduct);
  const size = sizes[selectedSizeIdx];
  if(!size) return;
  const key = currentProduct.id + "__" + size;
  if(!cart[key]) cart[key] = { id: currentProduct.id, size, qty };
  saveCart();
  updateBottomBar();
  openCart();
}

function addUpsellItem(pId, size){
  const key = pId + "__" + size;
  if(!cart[key]) cart[key] = { id: pId, size, qty: 0 };
  cart[key].qty += 1;
  saveCart();
  updateBottomBar();
  renderCartDrawer();
  const p = PRODUCTS.find(x => x.id === pId);
  if(p) showToast("Sumado: " + p.name + " (" + size + ")");
}

function getFreeShippingUpsells(missing){
  const inCartIds = new Set(Object.values(cart).map(i => i.id));
  const list = [];
  PRODUCTS.forEach(p => {
    if(!isOrderable(p) || p.cat === "mayorista" || inCartIds.has(p.id)) return;
    let bestSize = null, bestScore = Infinity, bestPrice = 0;
    getSizes(p).forEach(s => {
      const pr = getOfferPrice(p, p.prices[s]);
      const diff = pr >= missing ? (pr - missing) * 0.9 : (missing - pr) * 1.25;
      if(pr <= Math.max(missing * 2.2, 12000) && diff < bestScore){ bestScore = diff; bestSize = s; bestPrice = pr; }
    });
    if(bestSize) list.push({ product:p, size:bestSize, price:bestPrice, score:bestScore });
  });
  list.sort((a,b)=>a.score - b.score);
  return list.slice(0, 4);
}

function getCartStats(){
  const items = Object.entries(cart).map(([key, item]) => {
    const p = PRODUCTS.find(x => x.id === item.id) || (item.id === currentProduct.id ? currentProduct : null);
    if(!p) return null;
    const unitPrice = getOfferPrice(p, p.prices[item.size]);
    return { key, product: p, size: item.size, qty: item.qty, unitPrice, subtotal: unitPrice * item.qty };
  }).filter(Boolean);
  const count = items.reduce((a,i)=>a+i.qty, 0);
  const total = items.reduce((a,i)=>a+i.subtotal, 0);
  const hasWholesale = items.some(i => i.product.cat === "mayorista");
  return { items, count, total, hasWholesale };
}

function updateBottomBar(){
  const { count, total, hasWholesale } = getCartStats();
  document.getElementById("bottomCartCount").textContent = count;
  document.getElementById("bottomCartTotal").textContent = fmt(total);
  const shipStrip = document.getElementById("bottomShipStrip");
  const shipText = document.getElementById("bottomShipText");
  const shipTrack = document.getElementById("bottomShipTrack");
  const shipFill = document.getElementById("bottomShipFill");
  const th = Number(SITE_CONFIG.freeShippingThreshold) || 0;

  if(count > 0 && hasWholesale){
    shipStrip.style.display = "block"; shipStrip.classList.remove("unlocked"); shipTrack.style.display = "none";
    shipText.textContent = "📦 " + (SITE_CONFIG.wholesaleShippingText || "Envío mayorista a coordinar");
  } else if(count > 0 && th > 0){
    shipStrip.style.display = "block"; shipTrack.style.display = "block";
    shipFill.style.width = Math.min(100, Math.round((total/th)*100)) + "%";
    if(total >= th){ shipStrip.classList.add("unlocked"); shipText.textContent = "🎉 ¡Tenés envío gratis a domicilio!"; }
    else { shipStrip.classList.remove("unlocked"); shipText.textContent = "🚚 Sumá " + fmt(th - total) + " más para envío gratis"; }
  } else {
    shipStrip.style.display = "none";
  }
  document.getElementById("bottomCartWrap").classList.toggle("visible", count > 0);
}

let cartHistoryPushed = false;
let cartClosingViaCode = false;
function _closeCartDom(){
  document.getElementById("backdrop").classList.remove("open");
  document.getElementById("cartSheet").classList.remove("open");
  document.body.style.overflow = "";
}
function openCart(){
  if(SITE_CONFIG.pickupEnabled === false) customer.deliveryMode = "delivery";
  renderCartDrawer();
  document.getElementById("backdrop").classList.add("open");
  document.getElementById("cartSheet").classList.add("open");
  document.body.style.overflow = "hidden";
  try {
    if(!cartHistoryPushed){ history.pushState({ ngCart: true }, ""); cartHistoryPushed = true; }
  } catch(e){}
}
function closeCart(fromPopstate){
  _closeCartDom();
  if(!fromPopstate && cartHistoryPushed){
    cartHistoryPushed = false;
    cartClosingViaCode = true;
    try { history.back(); } catch(e){ cartClosingViaCode = false; }
  }
}
window.addEventListener("popstate", () => {
  if(cartClosingViaCode){ cartClosingViaCode = false; return; }
  if(cartHistoryPushed || document.getElementById("cartSheet").classList.contains("open")){
    cartHistoryPushed = false;
    _closeCartDom();
  }
});
function changeCartQty(key, d){
  if(!cart[key]) return;
  cart[key].qty += d;
  if(cart[key].qty <= 0) delete cart[key];
  saveCart();
  updateBottomBar();
  renderCartDrawer();
}

function renderCartDrawer(){
  const { items, total, hasWholesale } = getCartStats();
  const body = document.getElementById("cartBody");
  const footer = document.getElementById("cartFooter");
  if(!items.length){
    body.innerHTML = '<div style="text-align:center; padding:44px 16px; color:var(--muted);">Tu pedido está vacío</div>';
    footer.style.display = "none";
    return;
  }
  footer.style.display = "block";
  document.getElementById("drawerTotal").textContent = fmt(total);

  const itemsHtml = items.map(it => {
    const img = getImages(it.product)[0] || "";
    return '<div class="cart-row"><div class="cart-thumb">' + (img ? '<img src="' + escapeHtml(img) + '">' : escapeHtml(it.product.emoji || "🌰")) + '</div>' +
      '<div class="cart-row-info"><div class="cart-row-name">' + escapeHtml(it.product.name) + '</div><div class="cart-row-meta">' + escapeHtml(it.size) + ' · ' + fmt(it.unitPrice) + ' c/u</div><div class="cart-row-sub">' + fmt(it.subtotal) + '</div></div>' +
      '<div class="mini-stepper"><button data-k="' + escapeHtml(it.key) + '" onclick="changeCartQty(this.dataset.k,-1)">−</button><span>' + it.qty + '</span><button data-k="' + escapeHtml(it.key) + '" onclick="changeCartQty(this.dataset.k,1)">+</button></div></div>';
  }).join("");

  const pickupEnabled = SITE_CONFIG.pickupEnabled !== false;
  const th = Number(SITE_CONFIG.freeShippingThreshold) || 0;

  let upsellHtml = "";
  if(customer.deliveryMode === "delivery" && !hasWholesale && th > 0 && total < th){
    const missing = th - total;
    const sugs = getFreeShippingUpsells(missing);
    if(sugs.length){
      upsellHtml = '<div class="upsell-box"><div class="upsell-title">✨ Te faltan ' + fmt(missing) + ' para envío gratis — sumá en 1 toque:</div><div class="upsell-strip">' +
        sugs.map(sg => {
          const im = getImages(sg.product)[0] || "";
          return '<div class="upsell-item"><div class="upsell-thumb">' + (im ? '<img src="' + escapeHtml(im) + '">' : escapeHtml(sg.product.emoji || "🌰")) + '</div>' +
            '<div class="upsell-info"><div class="upsell-name">' + escapeHtml(sg.product.name) + '</div><div class="upsell-meta">' + escapeHtml(sg.size) + ' · <strong>' + fmt(sg.price) + '</strong></div></div>' +
            '<button class="upsell-add" data-id="' + sg.product.id + '" data-size="' + escapeHtml(sg.size) + '" onclick="addUpsellItem(Number(this.dataset.id),this.dataset.size)">+</button></div>';
        }).join("") + '</div></div>';
    }
  }

  let deliveryHtml = "";
  if(customer.deliveryMode === "delivery"){
    let note = "";
    if(hasWholesale) note = '<div class="ship-note-box">📦 ' + escapeHtml(SITE_CONFIG.wholesaleShippingText || "Envío mayorista a coordinar.") + '</div>';
    else if(th > 0 && total >= th) note = '<div class="ship-note-box ok">🎉 ¡Tenés envío gratis a domicilio!</div>';
    else if(th > 0) note = '<div class="ship-note-box">🚚 Agregá ' + fmt(th - total) + ' más para envío gratis.<br><small>' + escapeHtml(SITE_CONFIG.belowFreeShippingText || "") + '</small></div>';
    else if(SITE_CONFIG.belowFreeShippingText) note = '<div class="ship-note-box">🚚 ' + escapeHtml(SITE_CONFIG.belowFreeShippingText) + '</div>';
    deliveryHtml = note + '<input class="field" id="custAddress" type="text" placeholder="Dirección, barrio y localidad *" value="' + escapeHtml(customer.address) + '" oninput="customer.address=this.value;saveCustomer()">';
  } else {
    deliveryHtml = '<div class="pickup-note">📍 ' + escapeHtml(SITE_CONFIG.pickupNote || SITE_CONFIG.pickupLabel || "Retiro en punto de entrega.") + '</div>';
  }

  const aliasHtml = customer.payMethod === "transferencia" && SITE_CONFIG.transferAlias
    ? '<div class="alias-row"><span>Alias: <strong>' + escapeHtml(SITE_CONFIG.transferAlias) + '</strong></span><button class="copy-alias-btn" onclick="copyAlias()">Copiar</button></div>'
    : '';

  body.innerHTML = '<div class="cart-list">' + itemsHtml + '</div>' + upsellHtml +
    '<div class="checkout-block"><h3>' + (pickupEnabled ? '¿Cómo recibís tu pedido?' : 'Datos de envío') + '</h3>' +
    (pickupEnabled ? '<div class="segmented"><button class="seg-btn ' + (customer.deliveryMode==="delivery"?'active':'') + '" data-v="delivery" onclick="setDelivery(this.dataset.v)">🚚 Envío</button><button class="seg-btn ' + (customer.deliveryMode==="pickup"?'active':'') + '" data-v="pickup" onclick="setDelivery(this.dataset.v)">📍 Retiro</button></div>' : '') +
    deliveryHtml + '</div>' +
    '<div class="checkout-block"><h3>Tus datos</h3><input class="field" id="custName" type="text" placeholder="Tu nombre *" value="' + escapeHtml(customer.name) + '" oninput="customer.name=this.value;saveCustomer()"><input class="field" type="text" placeholder="Aclaración opcional (horario, timbre...)" value="' + escapeHtml(customer.notes) + '" oninput="customer.notes=this.value"></div>' +
    '<div class="checkout-block"><h3>Forma de pago</h3><div class="segmented" style="margin-bottom:0;"><button class="seg-btn ' + (customer.payMethod==="efectivo"?'active':'') + '" data-v="efectivo" onclick="setPay(this.dataset.v)">💵 Efectivo</button><button class="seg-btn ' + (customer.payMethod==="transferencia"?'active':'') + '" data-v="transferencia" onclick="setPay(this.dataset.v)">🏦 Transferencia</button></div>' + aliasHtml + '</div>';
}

function setDelivery(m){ customer.deliveryMode = m; saveCustomer(); renderCartDrawer(); }
function setPay(m){ customer.payMethod = m; saveCustomer(); renderCartDrawer(); }
function copyAlias(){
  if(!SITE_CONFIG.transferAlias) return;
  navigator.clipboard.writeText(SITE_CONFIG.transferAlias).then(()=>showToast("Alias copiado ✓")).catch(()=>showToast("Alias: " + SITE_CONFIG.transferAlias));
}

function sendWhatsApp(){
  const { items, total, hasWholesale } = getCartStats();
  if(!items.length) return;
  const name = (customer.name || "").trim();
  const address = (customer.address || "").trim();
  if(!name || (customer.deliveryMode==="delivery" && !address)){
    showToast(customer.deliveryMode==="delivery" ? "Completá tu nombre y dirección" : "Completá tu nombre");
    return;
  }
  saveCustomer();
  saveLastOrder();
  const th = Number(SITE_CONFIG.freeShippingThreshold) || 0;
  const freeShip = !hasWholesale && customer.deliveryMode==="delivery" && th > 0 && total >= th;
  let msg = "🌰 *Nuevo pedido — " + STORE_NAME + "*\\n\\n👤 *Nombre:* " + name + "\\n";
  if(customer.deliveryMode==="delivery"){
    const tag = hasWholesale ? " _(Envío mayorista a coordinar)_" : (freeShip ? " _(Envío gratis)_" : "");
    msg += "🚚 *Envío:* " + address + tag + "\\n";
  } else {
    msg += "📍 *Retiro:* " + (SITE_CONFIG.pickupLabel || "Punto de retiro") + "\\n";
  }
  if((customer.notes||"").trim()) msg += "📝 *Nota:* " + customer.notes.trim() + "\\n";
  msg += "\\n📦 *Pedido:*\\n";
  items.forEach(it => { msg += "• " + it.qty + " × " + it.product.name + " (" + it.size + ") — " + fmt(it.subtotal) + "\\n"; });
  msg += "\\n💰 *Total: " + fmt(total) + "*\\n💳 *Pago:* " + (customer.payMethod==="transferencia" ? "Transferencia (alias: " + (SITE_CONFIG.transferAlias||"consultar") + ")" : "Efectivo") + "\\n";
  window.open("https://wa.me/" + WHATSAPP_NUMBER + "?text=" + encodeURIComponent(msg), "_blank");
}

function shareThisPage(){
  const url = window.location.href;
  if(navigator.share) navigator.share({ title: currentProduct.name + " — Nogaletto", url }).catch(()=>{});
  else navigator.clipboard.writeText(url).then(()=>showToast("🔗 Link copiado")).catch(()=>showToast(url));
}

async function hydrate(){
  loadCustomer();
  try {
    const res = await fetch("/products.json?t=" + Date.now());
    if(res.ok){
      const data = await res.json();
      PRODUCTS = Array.isArray(data) ? data : (data.products || []);
      if(!Array.isArray(data) && data.config) SITE_CONFIG = { ...SITE_CONFIG, ...data.config };
      const fresh = PRODUCTS.find(x => x.id === PRODUCT_ID);
      if(fresh) currentProduct = fresh;
    }
  } catch(e){}
  loadCart();
  renderLivePurchase();
  updateBottomBar();
}
hydrate();
</script>
</body>
</html>`;
}

function main() {
  const raw = JSON.parse(fs.readFileSync(path.join(ROOT, "products.json"), "utf8"));
  const products = Array.isArray(raw) ? raw : (raw.products || []);
  const categories = Array.isArray(raw) ? [] : (raw.categories || []);
  const cfg = Array.isArray(raw) ? {} : (raw.config || {});

  const usedSlugs = new Set();
  for (const p of products) {
    let s = p.slug ? slugify(p.slug) : slugify(p.name);
    if (!s) s = `producto-${p.id}`;
    while (usedSlugs.has(s)) s = `${s}-${p.id}`;
    p.slug = s;
    usedSlugs.add(s);
  }

  fs.rmSync(DIST, { recursive: true, force: true });
  fs.mkdirSync(DIST, { recursive: true });

  const filesToCopy = ["index.html", "admin.html", "products.json", "CNAME", "favicon.ico", "favicon.png"];
  for (const fname of filesToCopy) {
    const src = path.join(ROOT, fname);
    if (fs.existsSync(src)) fs.copyFileSync(src, path.join(DIST, fname));
  }
  const assetsSrc = path.join(ROOT, "assets");
  if (fs.existsSync(assetsSrc)) fs.cpSync(assetsSrc, path.join(DIST, "assets"), { recursive: true });

  const adminDir = path.join(DIST, "admin");
  fs.mkdirSync(adminDir, { recursive: true });
  fs.copyFileSync(path.join(ROOT, "admin.html"), path.join(adminDir, "index.html"));

  const catMap = new Map(categories.map(c => [c.id, c]));
  const availableProducts = products.filter(p => isOrderable(p, cfg));
  const sitemapUrls = [`${SITE_URL}/`];

  for (const p of products) {
    const cat = catMap.get(p.cat);
    const sameCat = availableProducts.filter(x => x.id !== p.id && x.cat === p.cat);
    const others = availableProducts.filter(x => x.id !== p.id && x.cat !== p.cat);
    const related = [...sameCat, ...others].slice(0, 4);

    const outDir = path.join(DIST, "p", p.slug);
    fs.mkdirSync(outDir, { recursive: true });
    fs.writeFileSync(path.join(outDir, "index.html"), buildProductHtml(p, cat, cfg, related), "utf8");

    const sizes = getAvailableSizes(p);
    const shouldIndex = (p.visible !== false) && (!cat || cat.seoIndex !== false) && sizes.length > 0;
    if (shouldIndex) sitemapUrls.push(`${SITE_URL}/p/${p.slug}/`);
  }

  const today = new Date().toISOString().slice(0, 10);
  const sitemapXml = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${sitemapUrls.map((u, idx) => `  <url>
    <loc>${u}</loc>
    <lastmod>${today}</lastmod>
    <priority>${idx === 0 ? "1.0" : "0.8"}</priority>
  </url>`).join("\n")}
</urlset>
`;
  fs.writeFileSync(path.join(DIST, "sitemap.xml"), sitemapXml, "utf8");

  const robotsTxt = `User-agent: *
Allow: /
Disallow: /admin.html
Disallow: /admin/

Sitemap: ${SITE_URL}/sitemap.xml
`;
  fs.writeFileSync(path.join(DIST, "robots.txt"), robotsTxt, "utf8");

  console.log(`Build OK: ${products.length} product pages generated (${sitemapUrls.length - 1} indexed in sitemap.xml).`);
}

main();
