/* Safe DOM helpers, formatters, cuisine assets, and toast notifications. */

export const CUISINE_IMAGES = {
  Biryani: "/static/assets/images/cuisine-biryani.jpg",
  Chinese: "/static/assets/images/hero-banner.jpg",
  Desserts: "/static/assets/images/cuisine-desserts.jpg",
  Healthy: "/static/assets/images/cuisine-healthy.jpg",
  "North Indian": "/static/assets/images/cuisine-north-indian.jpg",
  Seafood: "/static/assets/images/cuisine-biryani.jpg",
  "South Indian": "/static/assets/images/auth-hero.jpg",
  "Street Food": "/static/assets/images/cuisine-north-indian.jpg",
};

const FALLBACK_IMAGE_SVG =
  "data:image/svg+xml," +
  encodeURIComponent(
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 260">` +
    `<defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1">` +
    `<stop offset="0%" stop-color="#22252b"/><stop offset="100%" stop-color="#141519"/>` +
    `</linearGradient></defs>` +
    `<rect width="400" height="260" fill="url(#g)"/>` +
    `<circle cx="200" cy="122" r="54" fill="none" stroke="#ff783f" stroke-opacity="0.45" stroke-width="2"/>` +
    `<circle cx="200" cy="122" r="34" fill="#ff783f" fill-opacity="0.12"/>` +
    `<text x="200" y="130" text-anchor="middle" fill="#ffb36b" font-family="system-ui,sans-serif" font-size="20" font-weight="700">TG</text>` +
    `<text x="200" y="206" text-anchor="middle" fill="#a1a4ac" font-family="system-ui,sans-serif" font-size="13">Twiggy Genie</text>` +
    `</svg>`
  );

export function cuisineImage(cuisine) {
  return CUISINE_IMAGES[cuisine] || FALLBACK_IMAGE_SVG;
}

export const DISH_IMAGES = {
  "vada pav": "/static/assets/images/dishes/vada-pav.jpg",
  "pav bhaji": "/static/assets/images/dishes/pav-bhaji.jpg",
  "rasmalai": "/static/assets/images/dishes/rasmalai.jpg",
  "kadai paneer": "/static/assets/images/dishes/kadai-paneer.jpg",
  "dal makhani": "/static/assets/images/dishes/dal-makhani.jpg",
  "chole bhature": "/static/assets/images/dishes/chole-bhature.jpg",
  "medu vada": "/static/assets/images/dishes/medu-vada.jpg",
  "idli sambar": "/static/assets/images/dishes/idli-sambar.jpg",
};

export function dishImage(dish) {
  if (dish?.image && typeof dish.image === "string") {
    return dish.image;
  }

  const name = String(dish?.name || "")
    .toLowerCase()
    .replace(/\s*\((large|regular|small|combo)\)\s*/g, "")
    .replace(/\s+/g, " ")
    .trim();

  return DISH_IMAGES[name] || cuisineImage(dish?.cuisine);
}

export function attachImageFallback(img, fallbackSrc = FALLBACK_IMAGE_SVG) {
  img.addEventListener(
    "error",
    () => {
      if (img.dataset.fallbackApplied) return;
      img.dataset.fallbackApplied = "1";
      img.src = fallbackSrc;
    },
    { once: true }
  );
  return img;
}

export function $(id) {
  return document.getElementById(id);
}

export function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === null || v === undefined || v === false) continue;
    if (k === "class") node.className = v;
    else if (k === "dataset") Object.assign(node.dataset, v);
    else if (k.startsWith("on") && typeof v === "function") node.addEventListener(k.slice(2).toLowerCase(), v);
    else if (k === "checked" || k === "disabled" || k === "selected") node[k] = Boolean(v);
    else node.setAttribute(k, String(v));
  }
  for (const child of children.flat()) {
    if (child === null || child === undefined || child === false) continue;
    node.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
  return node;
}

export function clear(node) {
  node.textContent = "";
  return node;
}

export function formatINR(amount) {
  const n = Number(amount || 0);
  return "₹" + n.toLocaleString("en-IN");
}

export function formatPriceBand(band) {
  const n = Math.max(1, Math.min(4, Number(band) || 2));
  return "₹".repeat(n);
}

export function formatRelativeTime(unixSeconds) {
  if (!unixSeconds) return "";
  const d = new Date(unixSeconds * 1000);
  return d.toLocaleString("en-IN", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
}

export function spiceLabel(level) {
  const n = Number(level) || 1;
  if (n >= 5) return "Fiery";
  if (n === 4) return "Spicy";
  if (n === 3) return "Medium";
  if (n === 2) return "Mild";
  return "Gentle";
}

export function dietLabel(diet) {
  const map = { veg: "Veg", jain: "Jain", eggetarian: "Eggetarian", nonveg: "Non-Veg" };
  return map[diet] || String(diet || "");
}

export function debounce(fn, delay = 250) {
  let timer = null;
  return (...args) => {
    clearTimeout(timer);
    timer = setTimeout(() => fn(...args), delay);
  };
}

export function setButtonLoading(btn, loading, loadingText = "Please wait...") {
  if (!btn) return;
  if (loading) {
    if (!btn.dataset.origText) btn.dataset.origText = btn.textContent;
    btn.disabled = true;
    clear(btn);
    btn.append(el("span", { class: "spinner", "aria-hidden": "true" }), loadingText);
  } else {
    btn.disabled = false;
    if (btn.dataset.origText) {
      btn.textContent = btn.dataset.origText;
      delete btn.dataset.origText;
    }
  }
}

export function toast(message, type = "info", duration = 3600) {
  const host = $("toast-container");
  if (!host) return;
  const node = el(
    "div",
    { class: `toast toast-${type}`, role: type === "error" ? "alert" : "status" },
    el("span", {}, message)
  );
  host.append(node);
  setTimeout(() => {
    node.style.opacity = "0";
    node.style.transition = "opacity 180ms ease";
    setTimeout(() => node.remove(), 200);
  }, duration);
}

export function readCookie(name) {
  const prefix = `${name}=`;
  for (const part of document.cookie.split(";")) {
    const trimmed = part.trim();
    if (trimmed.startsWith(prefix)) {
      return decodeURIComponent(trimmed.slice(prefix.length));
    }
  }
  return "";
}
