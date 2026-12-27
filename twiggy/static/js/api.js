/* Centralized API client for Twiggy Genie.
 * Uses HttpOnly cookie-based session authentication ONLY.
 * Never reads or stores bearer tokens in localStorage or sessionStorage.
 */
import { getState, setState } from "./state.js";
import { readCookie } from "./utils.js";

let unauthorizedHandler = null;

export function onUnauthorized(handler) {
  unauthorizedHandler = handler;
}

export class ApiError extends Error {
  constructor(message, status, data = null) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.data = data;
  }
}

function getCsrfToken() {
  return getState().csrfToken || readCookie("twiggy_csrf") || "";
}

async function request(path, { method = "GET", body, signal, skipAuthRedirect = false } = {}) {
  const headers = {};
  const isMutation = method !== "GET" && method !== "HEAD";
  if (body !== undefined) {
    headers["Content-Type"] = "application/json";
  }
  if (isMutation) {
    const csrf = getCsrfToken();
    if (csrf) headers["X-CSRF-Token"] = csrf;
  }

  let res;
  try {
    res = await fetch(path, {
      method,
      headers,
      credentials: "same-origin",
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal,
    });
  } catch (err) {
    if (err.name === "AbortError") throw err;
    throw new ApiError("Network error. Please check your connection and try again.", 0);
  }

  let data = null;
  const contentType = res.headers.get("content-type") || "";
  if (contentType.includes("application/json")) {
    try {
      data = await res.json();
    } catch {
      data = null;
    }
  }

  if (res.status === 401 && !skipAuthRedirect && unauthorizedHandler) {
    unauthorizedHandler("Your session expired. Please log in again.");
  }

  if (!res.ok) {
    const msg = (data && data.error) || `Request failed (${res.status})`;
    throw new ApiError(msg, res.status, data);
  }

  if (data && typeof data.csrf_token === "string") {
    setState({ csrfToken: data.csrf_token });
  }
  return data;
}

export const api = {
  // Browser cookie-only session authentication
  sessionLogin: (payload) => request("/api/session/login", { method: "POST", body: payload, skipAuthRedirect: true }),
  sessionSignup: (payload) => request("/api/session/signup", { method: "POST", body: payload, skipAuthRedirect: true }),
  me: () => request("/api/me", { skipAuthRedirect: true }),
  logout: () => request("/api/logout", { method: "POST", skipAuthRedirect: true }),
  updateProfile: (patch) => request("/api/me", { method: "PATCH", body: patch }),
  usual: () => request("/api/usual"),

  // Discovery (safe catalog data from core.py)
  restaurants: ({ cuisine = "", query = "" } = {}) => {
    const params = new URLSearchParams();
    if (cuisine) params.set("cuisine", cuisine);
    if (query) params.set("query", query);
    const qs = params.toString();
    return request(`/api/restaurants${qs ? `?${qs}` : ""}`);
  },
  menu: (restaurantId) => request(`/api/restaurants/${encodeURIComponent(restaurantId)}/menu`),
  search: (filters = {}) => {
    const params = new URLSearchParams();
    if (filters.query) params.set("query", filters.query);
    if (filters.cuisine) params.set("cuisine", filters.cuisine);
    if (filters.vegOnly) params.set("veg_only", "true");
    if (filters.maxPrice) params.set("max_price", String(filters.maxPrice));
    if (filters.minSpice && Number(filters.minSpice) > 1) params.set("min_spice", String(filters.minSpice));
    if (filters.maxEta) params.set("max_eta", String(filters.maxEta));
    if (filters.minRating && Number(filters.minRating) > 0) params.set("min_rating", String(filters.minRating));
    params.set("limit", String(filters.limit || 24));
    return request(`/api/search?${params.toString()}`);
  },

  // Cart & explicit server-side confirmation flow
  getCart: () => request("/api/cart"),
  setCartItem: (dishId, quantity) => request("/api/cart/item", { method: "POST", body: { dish_id: dishId, quantity } }),
  previewOrder: () => request("/api/orders/preview", { method: "POST" }),
  confirmOrder: (confirmationId) => request("/api/orders/confirm", { method: "POST", body: { confirmation_id: confirmationId } }),
  confirmLargeOrder: (confirmationId) => request("/api/orders/confirm-large", { method: "POST", body: { confirmation_id: confirmationId } }),
  placeOrder: (confirmationId) => request("/api/orders/place", { method: "POST", body: { confirmation_id: confirmationId } }),

  // Orders & live status tracking
  listOrders: () => request("/api/orders"),
  trackOrder: (orderId) => request(`/api/orders/${encodeURIComponent(orderId)}`),
  cancelOrder: (orderId) => request(`/api/orders/${encodeURIComponent(orderId)}/cancel`, { method: "POST" }),

  // Genie NDJSON chat streaming
  async streamChat(message, { onEvent, signal } = {}) {
    const csrf = getCsrfToken();
    const res = await fetch("/chat", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(csrf ? { "X-CSRF-Token": csrf } : {}),
      },
      credentials: "same-origin",
      body: JSON.stringify({ message }),
      signal,
    });

    if (res.status === 401) {
      if (unauthorizedHandler) unauthorizedHandler("Your session expired. Please log in again.");
      throw new ApiError("Your session expired. Please log in again.", 401);
    }

    if (!res.ok) {
      let msg = `Chat failed (${res.status})`;
      try {
        const j = await res.json();
        if (j && j.error) msg = j.error;
      } catch {
        // ignore parse error
      }
      throw new ApiError(msg, res.status);
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split("\n");
      buffer = lines.pop();
      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        try {
          const event = JSON.parse(trimmed);
          if (onEvent) onEvent(event);
        } catch {
          // ignore malformed partial line
        }
      }
    }
    const tail = buffer.trim();
    if (tail) {
      try {
        const event = JSON.parse(tail);
        if (onEvent) onEvent(event);
      } catch {
        // ignore trailing fragment
      }
    }
  },
};
