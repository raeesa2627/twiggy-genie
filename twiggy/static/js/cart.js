/* Slide-over cart sidebar, server-verified preview, and 2-step (>₹2,000) confirmation. */
import { api } from "./api.js";
import { getState, setState } from "./state.js";
import { el, clear, cuisineImage, attachImageFallback, formatINR, toast, setButtonLoading } from "./utils.js";
import { getRestaurantCuisine } from "./discovery.js";

let cartBusy = false;
let checkoutBusy = false;

export function findCartQty(dishId) {
  const items = getState().cart?.items || [];
  const hit = items.find((i) => i.dish_id === dishId);
  return hit ? hit.qty : 0;
}

export async function addDishToCart(dishId, quantity, label = "Item") {
  if (cartBusy) return;
  cartBusy = true;
  try {
    const cart = await api.setCartItem(dishId, quantity);
    setState({ cart });
    toast(quantity === 0 ? `Removed ${label}.` : `${label} updated in cart (${quantity}).`, "success");
  } catch (err) {
    if (err.status !== 401) {
      toast(err.message || "Could not update cart.", "error");
    }
  } finally {
    cartBusy = false;
  }
}

async function startCheckoutPreview(btn) {
  if (checkoutBusy) return;
  checkoutBusy = true;
  setButtonLoading(btn, true, "Preparing preview...");
  try {
    const preview = await api.previewOrder();
    setState({
      preview,
      pendingConfirm: {
        step: "preview", // "preview" | "large_confirm"
        confirmationId: preview.confirmation_id,
        error: "",
      },
      cartOpen: false,
    });
  } catch (err) {
    if (err.status !== 401) {
      toast(err.message || "Could not create order preview.", "error");
    }
  } finally {
    checkoutBusy = false;
    setButtonLoading(btn, false);
  }
}

export function renderCartDrawer(container, state) {
  clear(container);
  if (!state.cartOpen) return;

  const { cart, user } = state;
  const items = cart?.items || [];
  const total = cart?.total || 0;
  const overBudget = user && total > user.budget;
  const isLarge = total > 2000;
  const close = () => setState({ cartOpen: false });

  const body = items.length
    ? el(
        "div",
        { style: "display:flex;flex-direction:column;gap:12px" },
        ...items.map((item) => {
          const thumb = attachImageFallback(
            el("img", {
              class: "cart-item-thumb",
              src: cuisineImage(getRestaurantCuisine(item.restaurant_id)),
              alt: item.name,
            })
          );
          return el(
            "div",
            { class: "cart-item" },
            thumb,
            el(
              "div",
              { class: "cart-item-info" },
              el("div", { class: "cart-item-title" }, item.name),
              el("div", { class: "cart-item-sub" }, `${item.restaurant} · ${formatINR(item.price)} each`),
              el(
                "div",
                { class: "cart-item-actions" },
                el(
                  "div",
                  { class: "qty-stepper", role: "group", "aria-label": `Quantity for ${item.name}` },
                  el(
                    "button",
                    {
                      type: "button",
                      "aria-label": `Decrease ${item.name}`,
                      disabled: cartBusy,
                      onclick: () => addDishToCart(item.dish_id, Math.max(0, item.qty - 1), item.name),
                    },
                    "−"
                  ),
                  el("span", {}, String(item.qty)),
                  el(
                    "button",
                    {
                      type: "button",
                      "aria-label": `Increase ${item.name}`,
                      disabled: cartBusy || item.qty >= 50,
                      onclick: () => addDishToCart(item.dish_id, item.qty + 1, item.name),
                    },
                    "+"
                  )
                ),
                el("strong", { style: "font-size:0.9rem" }, formatINR(item.price * item.qty))
              ),
              el(
                "button",
                {
                  type: "button",
                  class: "btn btn-ghost btn-sm",
                  style: "align-self:flex-start;padding:4px 0;color:var(--error)",
                  disabled: cartBusy,
                  onclick: () => addDishToCart(item.dish_id, 0, item.name),
                },
                "Remove"
              )
            )
          );
        })
      )
    : el(
        "div",
        { class: "state-card", style: "margin:auto 0" },
        el("h3", {}, "Your cart is empty"),
        el("p", {}, "Browse safe kitchens or ask Genie to build your meal."),
        el(
          "button",
          {
            type: "button",
            class: "btn btn-primary",
            onclick: () => {
              close();
              setState({ view: "discover" });
            },
          },
          "Explore restaurants"
        )
      );

  const footer = items.length
    ? el(
        "div",
        { class: "drawer-footer" },
        overBudget
          ? el(
              "div",
              { class: "alert alert-warning" },
              `This cart exceeds your ${formatINR(user.budget)} budget by ${formatINR(total - user.budget)}.`
            )
          : null,
        isLarge
          ? el(
              "div",
              { class: "alert alert-warning" },
              "Orders above ₹2,000 require a separate second confirmation at checkout."
            )
          : null,
        user?.address
          ? el("div", { class: "summary-row" }, el("span", {}, "Deliver to"), el("span", { style: "max-width:220px;text-align:right" }, user.address))
          : null,
        el("div", { class: "summary-row" }, el("span", {}, "Subtotal"), el("span", {}, formatINR(total))),
        el("div", { class: "summary-row total" }, el("span", {}, "Total"), el("span", {}, formatINR(total))),
        el(
          "button",
          {
            type: "button",
            class: "btn btn-primary btn-block",
            onclick: (e) => startCheckoutPreview(e.currentTarget),
          },
          "Review & confirm order"
        )
      )
    : null;

  const backdrop = el(
    "div",
    {
      class: "drawer-backdrop",
      role: "dialog",
      "aria-modal": "true",
      "aria-label": "Shopping cart",
      onclick: (e) => {
        if (e.target === backdrop) close();
      },
    },
    el(
      "aside",
      { class: "drawer-panel" },
      el(
        "div",
        { class: "drawer-header" },
        el("div", {}, el("h2", { style: "font-size:var(--text-xl)" }, "Your Cart"), el("p", { class: "muted", style: "font-size:var(--text-xs)" }, `${items.length} dish${items.length === 1 ? "" : "es"}`)),
        el("button", { type: "button", class: "btn btn-ghost btn-sm", "aria-label": "Close cart", onclick: close }, "Close")
      ),
      el("div", { class: "drawer-body" }, body),
      footer
    )
  );

  container.append(backdrop);
}

export function renderCheckoutModal(container, state, { onOrderPlaced } = {}) {
  const { preview, pendingConfirm, user } = state;
  if (!preview || !pendingConfirm) return;

  const close = () => setState({ preview: null, pendingConfirm: null });
  const isLargeStep = pendingConfirm.step === "large_confirm";

  const handleConfirmStep1 = async (btn) => {
    if (checkoutBusy) return;
    checkoutBusy = true;
    setButtonLoading(btn, true, "Confirming...");
    try {
      const conf = await api.confirmOrder(pendingConfirm.confirmationId);
      if (conf.requires_second_confirmation) {
        setState({
          pendingConfirm: {
            ...pendingConfirm,
            step: "large_confirm",
            error: "",
          },
        });
        return;
      }
      const placed = await api.placeOrder(pendingConfirm.confirmationId);
      setState({
        preview: null,
        pendingConfirm: null,
        cart: { items: [], total: 0 },
        view: "orders",
      });
      toast(`Order ${placed.order_id} placed!`, "success");
      if (onOrderPlaced) onOrderPlaced(placed.order_id);
    } catch (err) {
      if (err.status !== 401) {
        setState({ pendingConfirm: { ...pendingConfirm, error: err.message || "Confirmation failed." } });
      }
    } finally {
      checkoutBusy = false;
      setButtonLoading(btn, false);
    }
  };

  const handleLargeConfirm = async (btn) => {
    if (checkoutBusy) return;
    checkoutBusy = true;
    setButtonLoading(btn, true, "Placing order...");
    try {
      await api.confirmLargeOrder(pendingConfirm.confirmationId);
      const placed = await api.placeOrder(pendingConfirm.confirmationId);
      setState({
        preview: null,
        pendingConfirm: null,
        cart: { items: [], total: 0 },
        view: "orders",
      });
      toast(`Large order ${placed.order_id} confirmed and placed!`, "success");
      if (onOrderPlaced) onOrderPlaced(placed.order_id);
    } catch (err) {
      if (err.status !== 401) {
        setState({ pendingConfirm: { ...pendingConfirm, error: err.message || "Large-order confirmation failed." } });
      }
    } finally {
      checkoutBusy = false;
      setButtonLoading(btn, false);
    }
  };

  const body = el(
    "div",
    { class: "modal-body" },
    el(
      "div",
      { class: "checkout-step-banner" },
      el("span", { class: isLargeStep ? "badge badge-warning" : "badge badge-accent" }, isLargeStep ? "Step 2 of 2" : "Step 1"),
      el(
        "span",
        {},
        isLargeStep
          ? "Second explicit confirmation required by server for orders above ₹2,000."
          : "Review the server-verified order preview below before confirming."
      )
    ),
    pendingConfirm.error ? el("div", { class: "alert alert-error", role: "alert" }, pendingConfirm.error) : null,
    preview.over_budget
      ? el("div", { class: "alert alert-warning" }, `Server flag: total ${formatINR(preview.total)} exceeds your ${formatINR(user?.budget || 0)} budget.`)
      : null,
    preview.large_order && !isLargeStep
      ? el("div", { class: "alert alert-warning" }, "Because this order exceeds ₹2,000, you will be asked for a separate second confirmation.")
      : null,
    el(
      "div",
      { class: "order-items-list" },
      ...(preview.items || []).map((item) =>
        el(
          "div",
          { class: "order-item-row" },
          el("span", {}, `${item.qty} × ${item.name} (${item.restaurant})`),
          el("strong", {}, formatINR(item.price * item.qty))
        )
      ),
      el(
        "div",
        { class: "summary-row total" },
        el("span", {}, "Server-verified total"),
        el("span", {}, formatINR(preview.total))
      )
    ),
    user?.address
      ? el("div", { class: "summary-row" }, el("span", {}, "Delivery address"), el("strong", {}, user.address))
      : null,
    el(
      "div",
      { class: "subtle mono", style: "font-size:0.7rem" },
      `Confirmation ID: ${preview.confirmation_id} · Single-use · Expires in 5 minutes`
    )
  );

  const backdrop = el(
    "div",
    { class: "modal-backdrop", role: "dialog", "aria-modal": "true", "aria-label": "Confirm order" },
    el(
      "div",
      { class: "modal-panel", style: "max-width:560px" },
      el(
        "div",
        { class: "modal-header" },
        el(
          "div",
          {},
          el("h2", { style: "font-size:var(--text-xl)" }, isLargeStep ? "Confirm large order" : "Order preview"),
          el("p", { class: "muted", style: "font-size:var(--text-xs);margin-top:4px" }, isLargeStep ? "Final verification before placing order." : "Prices, diet, and allergen rules verified on server.")
        ),
        el("button", { type: "button", class: "btn btn-ghost btn-sm", onclick: close }, "Cancel")
      ),
      body,
      el(
        "div",
        { class: "modal-footer" },
        el("button", { type: "button", class: "btn btn-secondary", onclick: close }, "Go back"),
        isLargeStep
          ? el(
              "button",
              { type: "button", class: "btn btn-primary", onclick: (e) => handleLargeConfirm(e.currentTarget) },
              `Confirm & place ${formatINR(preview.total)}`
            )
          : el(
              "button",
              { type: "button", class: "btn btn-primary", onclick: (e) => handleConfirmStep1(e.currentTarget) },
              preview.large_order ? "Continue to large-order confirm" : `Confirm & place ${formatINR(preview.total)}`
            )
      )
    )
  );

  container.append(backdrop);
}
