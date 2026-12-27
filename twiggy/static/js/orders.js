/* Order confirmation, live status timeline, cancellation, and order history. */
import { api } from "./api.js";
import { getState, setState } from "./state.js";
import { $, el, clear, formatINR, formatRelativeTime, toast, setButtonLoading } from "./utils.js";

const STEP_COPY = {
  PLACED: { title: "Order placed", desc: "Received by Twiggy Genie and verified." },
  ACCEPTED: { title: "Accepted by kitchen", desc: "Restaurant confirmed your safe items." },
  PREPARING: { title: "Preparing your meal", desc: "Freshly cooking your order now." },
  OUT_FOR_DELIVERY: { title: "Out for delivery", desc: "On the way to your address." },
  DELIVERED: { title: "Delivered", desc: "Enjoy your meal!" },
};

let ordersLoading = false;
let ordersError = "";
let pollTimer = null;

function statusBadgeClass(status) {
  if (status === "CANCELLED") return "badge badge-error";
  if (status === "DELIVERED") return "badge badge-success";
  if (status === "OUT_FOR_DELIVERY" || status === "PREPARING") return "badge badge-accent";
  return "badge badge-warning";
}

function stopPolling() {
  if (pollTimer) {
    clearInterval(pollTimer);
    pollTimer = null;
  }
}

export function stopOrderPolling() {
  stopPolling();
}

function ensurePolling() {
  const state = getState();
  if (!state.user || state.view !== "orders") {
    stopPolling();
    return;
  }
  const hasActive = (state.orders || []).some((o) => !o.cancelled && o.status !== "DELIVERED");
  if (!hasActive) {
    stopPolling();
    return;
  }
  if (!pollTimer) {
    pollTimer = setInterval(() => {
      if (getState().view !== "orders" || !getState().user) {
        stopPolling();
        return;
      }
      loadOrders({ silent: true });
    }, 5000);
  }
}

export async function loadOrders({ selectOrderId = null, silent = false } = {}) {
  if (!getState().user) return;
  if (!silent) {
    ordersLoading = true;
    ordersError = "";
  }
  try {
    const res = await api.listOrders();
    const orders = res.orders || [];
    const currentId = selectOrderId || getState().activeOrder?.order_id;
    const nextActive = orders.find((o) => o.order_id === currentId) || orders[0] || null;
    setState({ orders, activeOrder: nextActive });
    ensurePolling();
  } catch (err) {
    if (err.status !== 401 && !silent) {
      ordersError = err.message || "Could not load orders.";
      setState({ orders: getState().orders.slice() });
    }
  } finally {
    ordersLoading = false;
    if (!silent && !ordersError && getState().view === "orders") {
      const main = $("app-main");
      if (main) renderOrdersView(main, getState());
    }
  }
}

async function handleCancelOrder(orderId, btn) {
  setButtonLoading(btn, true, "Cancelling...");
  try {
    await api.cancelOrder(orderId);
    toast(`Order ${orderId} cancelled.`, "info");
    await loadOrders({ selectOrderId: orderId });
  } catch (err) {
    if (err.status !== 401) {
      toast(err.message || "Could not cancel order.", "error");
    }
    setButtonLoading(btn, false);
  }
}

function renderOrderDetail(order) {
  if (!order) {
    return el(
      "div",
      { class: "order-detail-card" },
      el(
        "div",
        { class: "state-card", style: "border:0;padding:var(--space-8) var(--space-4)" },
        el("h3", {}, "No orders yet"),
        el("p", {}, "Once you confirm an order, track every live kitchen step here."),
        el("button", { type: "button", class: "btn btn-primary", onclick: () => setState({ view: "discover" }) }, "Browse restaurants")
      )
    );
  }

  const states = order.states || ["PLACED", "ACCEPTED", "PREPARING", "OUT_FOR_DELIVERY", "DELIVERED"];
  const timeline = order.cancelled
    ? el("div", { class: "alert alert-error" }, "This order was cancelled before preparation started.")
    : el(
        "div",
        { class: "timeline" },
        ...states.map((st, idx) => {
          const isDone = idx < order.step_index || (idx === order.step_index && st === "DELIVERED");
          const isActive = idx === order.step_index && st !== "DELIVERED";
          const copy = STEP_COPY[st] || { title: st, desc: "" };
          return el(
            "div",
            { class: `timeline-step ${isDone ? "done" : ""} ${isActive ? "active" : ""}` },
            el("div", { class: "timeline-dot", "aria-hidden": "true" }, isDone ? "✓" : ""),
            el("div", { class: "timeline-copy" }, el("strong", {}, copy.title), el("span", {}, copy.desc))
          );
        })
      );

  const itemsList = order.items?.length
    ? el(
        "div",
        { class: "order-items-list" },
        ...order.items.map((item) =>
          el(
            "div",
            { class: "order-item-row" },
            el("span", {}, `${item.qty} × ${item.name}`),
            el("strong", {}, formatINR(item.price * item.qty))
          )
        ),
        el("div", { class: "summary-row total" }, el("span", {}, "Total"), el("span", {}, formatINR(order.total)))
      )
    : el("div", { class: "summary-row total" }, el("span", {}, "Order total"), el("span", {}, formatINR(order.total)));

  return el(
    "article",
    { class: "order-detail-card" },
    el(
      "div",
      { class: "order-head" },
      el(
        "div",
        {},
        el("span", { class: "order-id" }, `Order #${order.order_id}`),
        el("h2", { style: "font-size:var(--text-2xl);margin-top:4px" }, order.restaurant || "Twiggy Genie Order"),
        el("p", { class: "muted", style: "font-size:var(--text-xs);margin-top:4px" }, formatRelativeTime(order.placed))
      ),
      el("span", { class: statusBadgeClass(order.status) }, order.status.replaceAll("_", " "))
    ),
    !order.cancelled && order.status !== "DELIVERED" && order.eta_seconds_remaining > 0
      ? el(
          "div",
          { class: "checkout-step-banner" },
          el("strong", {}, `Simulated tracker:`),
          `~${order.eta_seconds_remaining}s remaining (updates every 5s)`
        )
      : null,
    timeline,
    itemsList,
    order.address ? el("div", { class: "summary-row" }, el("span", {}, "Delivery address"), el("strong", {}, order.address)) : null,
    el(
      "div",
      { style: "display:flex;gap:10px;flex-wrap:wrap;justify-content:space-between;align-items:center" },
      el(
        "button",
        { type: "button", class: "btn btn-secondary btn-sm", onclick: () => loadOrders({ selectOrderId: order.order_id }) },
        "Refresh status"
      ),
      order.can_cancel
        ? el(
            "button",
            {
              type: "button",
              class: "btn btn-danger btn-sm",
              onclick: (e) => handleCancelOrder(order.order_id, e.currentTarget),
            },
            "Cancel order"
          )
        : null
    )
  );
}

export function renderOrdersView(container, state) {
  clear(container);
  ensurePolling();

  const { orders, activeOrder } = state;

  const header = el(
    "div",
    { class: "section-header" },
    el("div", {}, el("h1", { style: "font-size:var(--text-2xl)" }, "Orders & live tracking"), el("p", {}, "Live status pulled directly from your account orders.")),
    el("button", { type: "button", class: "btn btn-secondary btn-sm", onclick: () => loadOrders() }, "Refresh")
  );

  if (ordersLoading && !orders.length) {
    container.append(
      el(
        "div",
        { class: "view orders-view" },
        header,
        el("div", { class: "state-card" }, el("div", { class: "spinner spinner-lg" }), el("p", {}, "Loading your orders…"))
      )
    );
    return;
  }

  if (ordersError && !orders.length) {
    container.append(
      el(
        "div",
        { class: "view orders-view" },
        header,
        el(
          "div",
          { class: "state-card" },
          el("h3", {}, "Couldn't load orders"),
          el("p", {}, ordersError),
          el("button", { type: "button", class: "btn btn-primary", onclick: () => loadOrders() }, "Retry")
        )
      )
    );
    return;
  }

  const historyCard = el(
    "aside",
    { class: "order-history-card" },
    el("h3", { style: "font-size:var(--text-lg)" }, `Order history (${orders.length})`),
    orders.length
      ? el(
          "div",
          { class: "order-list" },
          ...orders.map((o) =>
            el(
              "button",
              {
                type: "button",
                class: `order-row-card ${activeOrder?.order_id === o.order_id ? "selected" : ""}`,
                onclick: () => setState({ activeOrder: o }),
              },
              el(
                "div",
                { style: "display:flex;justify-content:space-between;align-items:center;gap:8px;width:100%" },
                el("strong", { style: "font-size:var(--text-sm)" }, o.restaurant || `Order #${o.order_id}`),
                el("span", { class: statusBadgeClass(o.status) }, o.status.replaceAll("_", " "))
              ),
              el(
                "div",
                { style: "display:flex;justify-content:space-between;font-size:0.75rem;color:var(--text-secondary);width:100%" },
                el("span", { class: "mono" }, `#${o.order_id}`),
                el("strong", { style: "color:var(--text)" }, formatINR(o.total))
              ),
              el("div", { class: "subtle", style: "font-size:0.72rem" }, formatRelativeTime(o.placed))
            )
          )
        )
      : el("p", { class: "muted", style: "font-size:var(--text-sm)" }, "Your past and active orders will appear here.")
  );

  container.append(el("div", { class: "view orders-view" }, header, el("div", { class: "order-layout" }, renderOrderDetail(activeOrder), historyCard)));
}
