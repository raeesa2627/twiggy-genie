/* Twiggy Genie — Complete Frontend Entry Point.
 * Uses HttpOnly cookie-only browser authentication (/api/session/*, /api/me, /api/logout).
 */
import { onUnauthorized } from "./api.js";
import { getState, setState, subscribe, resetSessionState } from "./state.js";
import { $, el, clear, formatINR, dietLabel, setButtonLoading } from "./utils.js";
import { renderAuthView, restoreSession, performLogout } from "./auth.js";
import { renderDiscoveryView, renderMenuModal, loadDiscovery, resetDiscoveryCache } from "./discovery.js";
import { renderChatView, sendChatMessage, stopOrderStreams } from "./chat.js";
import { renderProfileView } from "./profile.js";
import { renderCartDrawer, renderCheckoutModal } from "./cart.js";
import { renderOrdersView, loadOrders, stopOrderPolling } from "./orders.js";

let authMessage = "";
let prev = {};

const NAV_ITEMS = [
  { id: "discover", label: "Discover" },
  { id: "chat", label: "Genie AI" },
  { id: "orders", label: "Orders" },
  { id: "profile", label: "Profile" },
];

function cartItemCount(cart) {
  return (cart?.items || []).reduce((sum, item) => sum + (item.qty || 0), 0);
}

function switchView(viewId) {
  stopOrderPolling();
  setState({ view: viewId });
  if (viewId === "discover") {
    loadDiscovery();
  } else if (viewId === "orders") {
    loadOrders();
  }
}

function askGenie(promptText) {
  stopOrderPolling();
  setState({ view: "chat" });
  if (promptText) sendChatMessage(promptText);
}

function renderTopNav(container, state) {
  clear(container);
  const { user, view, cart } = state;
  const count = cartItemCount(cart);

  const brandBtn = el(
    "button",
    { type: "button", class: "brand", onclick: () => switchView("discover") },
    el("span", { class: "brand-mark", "aria-hidden": "true" }, "T"),
    el("span", {}, "Twiggy ", el("span", { class: "brand-accent" }, "Genie"))
  );

  const navLinks = el(
    "nav",
    { class: "nav-links", "aria-label": "Primary navigation" },
    ...NAV_ITEMS.map((item) =>
      el(
        "button",
        {
          type: "button",
          class: `nav-link ${view === item.id ? "active" : ""}`,
          "aria-current": view === item.id ? "page" : undefined,
          onclick: () => switchView(item.id),
        },
        item.label
      )
    )
  );

  const logoutBtn = el(
    "button",
    {
      type: "button",
      class: "btn btn-ghost btn-sm",
      onclick: async (e) => {
        const btn = e.currentTarget;
        setButtonLoading(btn, true, "...");
        authMessage = "";
        stopOrderPolling();
        stopOrderStreams();
        resetDiscoveryCache();
        await performLogout();
      },
    },
    "Log out"
  );

  const profilePill = el(
    "div",
    { class: "profile-pill", title: `${user.email || "Authenticated"} · ${user.city}` },
    el("span", { class: "profile-dot", "aria-hidden": "true" }),
    el("strong", {}, user.city),
    el("span", {}, `· ${dietLabel(user.diet)} · ${formatINR(user.budget)}`)
  );

  const cartBtn = el(
    "button",
    {
      type: "button",
      class: "cart-trigger",
      "aria-label": `Open cart (${count} items)`,
      onclick: () => setState({ cartOpen: !getState().cartOpen }),
    },
    "Cart",
    el("span", { class: "cart-badge" }, String(count))
  );

  container.append(
    el("div", { class: "top-nav-inner" }, brandBtn, navLinks, el("div", { class: "nav-actions" }, profilePill, cartBtn, logoutBtn))
  );
}

function renderMobileNav(container, state) {
  clear(container);
  const { view, cart } = state;
  const count = cartItemCount(cart);

  container.append(
    el(
      "div",
      { class: "mobile-nav-inner" },
      ...NAV_ITEMS.map((item) =>
        el(
          "button",
          {
            type: "button",
            class: `mobile-nav-btn ${view === item.id ? "active" : ""}`,
            onclick: () => switchView(item.id),
          },
          item.label
        )
      ),
      el(
        "button",
        {
          type: "button",
          class: `mobile-nav-btn ${state.cartOpen ? "active" : ""}`,
          onclick: () => setState({ cartOpen: !getState().cartOpen }),
        },
        `Cart (${count})`
      )
    )
  );
}

function render(state) {
  const boot = $("boot-screen");
  const authRoot = $("auth-root");
  const appShell = $("app-shell");
  const drawerRoot = $("drawer-root");
  const modalRoot = $("modal-root");

  if (!state.authChecked) {
    boot.classList.remove("hidden");
    authRoot.classList.add("hidden");
    appShell.classList.add("hidden");
    return;
  }

  boot.classList.add("hidden");

  if (!state.user) {
    stopOrderPolling();
    appShell.classList.add("hidden");
    clear(drawerRoot);
    clear(modalRoot);
    authRoot.classList.remove("hidden");
    if (!authRoot.dataset.rendered || authRoot.dataset.message !== authMessage) {
      authRoot.dataset.rendered = "1";
      authRoot.dataset.message = authMessage;
      renderAuthView(authRoot, {
        message: authMessage,
        onAuthenticated: () => {
          authMessage = "";
          authRoot.dataset.rendered = "";
          resetDiscoveryCache();
          loadDiscovery(true);
        },
      });
    }
    prev = state;
    return;
  }

  authRoot.classList.add("hidden");
  authRoot.dataset.rendered = "";
  appShell.classList.remove("hidden");

  // Nav updates when user/view/cart changes
  if (prev.user !== state.user || prev.view !== state.view || prev.cart !== state.cart || prev.cartOpen !== state.cartOpen) {
    renderTopNav($("top-nav"), state);
    renderMobileNav($("mobile-nav"), state);
  }

  // Main view updates selectively so input focus isn't lost unnecessarily
  const main = $("app-main");
  const viewChanged = prev.view !== state.view || prev.user !== state.user;
  if (state.view === "discover") {
    if (viewChanged || prev.restaurants !== state.restaurants || prev.dishes !== state.dishes || prev.filters !== state.filters || prev.cart !== state.cart) {
      renderDiscoveryView(main, state, { onAskGenie: askGenie });
    }
  } else if (state.view === "chat") {
    if (viewChanged || prev.chatMessages !== state.chatMessages || prev.chatBusy !== state.chatBusy || prev.cart !== state.cart ||
        prev.usual !== state.usual || prev.speakTick !== state.speakTick) {
      renderChatView(main, state);
    }
  } else if (state.view === "profile") {
    if (viewChanged) renderProfileView(main, state);
  } else if (state.view === "orders") {
    if (viewChanged || prev.orders !== state.orders || prev.activeOrder !== state.activeOrder) {
      renderOrdersView(main, state);
    }
  }

  // Drawer (cart sidebar)
  if (prev.cartOpen !== state.cartOpen || prev.cart !== state.cart || prev.user !== state.user) {
    renderCartDrawer(drawerRoot, state);
  }

  // Modals (menu viewer OR checkout confirmation)
  if (prev.activeMenu !== state.activeMenu || prev.preview !== state.preview || prev.pendingConfirm !== state.pendingConfirm || prev.cart !== state.cart) {
    clear(modalRoot);
    if (state.preview && state.pendingConfirm) {
      renderCheckoutModal(modalRoot, state, {
        onOrderPlaced: (orderId) => loadOrders({ selectOrderId: orderId }),
      });
    } else if (state.activeMenu) {
      renderMenuModal(modalRoot, state);
    }
  }

  prev = state;
}

document.addEventListener("keydown", (e) => {
  if (e.key !== "Escape") return;
  const s = getState();
  if (s.pendingConfirm || s.preview) {
    setState({ preview: null, pendingConfirm: null });
  } else if (s.activeMenu) {
    setState({ activeMenu: null });
  } else if (s.cartOpen) {
    setState({ cartOpen: false });
  }
});

onUnauthorized((msg) => {
  stopOrderPolling();
  stopOrderStreams();
  resetDiscoveryCache();
  authMessage = msg || "Your session expired. Please log in again.";
  resetSessionState();
});

subscribe(render);

(async function init() {
  render(getState());
  const profile = await restoreSession();
  if (profile) {
    loadDiscovery(true);
  }
})();
