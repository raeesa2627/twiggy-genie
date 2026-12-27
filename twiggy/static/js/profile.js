/* Profile: edit address, diet, allergens, budget and the delivery location used for ETA (M1, M2). */
import { api } from "./api.js";
import { el, clear, setButtonLoading, toast } from "./utils.js";
import { applyAuthenticatedProfile } from "./auth.js";
import { resetDiscoveryCache } from "./discovery.js";

const ALLERGEN_OPTIONS = ["peanut", "dairy", "gluten", "soy", "egg", "shellfish", "tree_nut"];
const DIET_OPTIONS = [
  { value: "veg", label: "Vegetarian" },
  { value: "jain", label: "Jain" },
  { value: "eggetarian", label: "Eggetarian" },
  { value: "nonveg", label: "Non-Veg" },
];

export function renderProfileView(container, state) {
  clear(container);
  const { user } = state;
  const chosen = new Set(user.allergens || []);
  let location = null; // {lat, lng} picked in this session, saved on submit

  const errorBox = el("div", { class: "alert alert-error hidden", role: "alert" });
  const address = el("input", { id: "profile-address", class: "input", type: "text", value: user.address || "", required: true, autocomplete: "street-address" });
  const diet = el(
    "select",
    { id: "profile-diet", class: "select" },
    ...DIET_OPTIONS.map((d) => el("option", { value: d.value, selected: d.value === user.diet }, d.label))
  );
  const budget = el("input", { id: "profile-budget", class: "input", type: "number", min: "50", step: "10", value: String(user.budget) });
  const extraKnown = (user.allergens || []).filter((a) => !ALLERGEN_OPTIONS.includes(a));
  const extra = el("input", {
    id: "profile-allergens-extra",
    class: "input",
    type: "text",
    value: extraKnown.join(", "),
    placeholder: "Other allergies, comma separated",
  });
  const chips = el(
    "div",
    { class: "chip-group", role: "group", "aria-label": "Allergies to block" },
    ...ALLERGEN_OPTIONS.map((a) => {
      const b = el(
        "button",
        {
          type: "button",
          class: `chip${chosen.has(a) ? " selected" : ""}`,
          "aria-pressed": String(chosen.has(a)),
          onclick: () => {
            if (chosen.has(a)) chosen.delete(a);
            else chosen.add(a);
            b.classList.toggle("selected", chosen.has(a));
            b.setAttribute("aria-pressed", String(chosen.has(a)));
          },
        },
        a.replace("_", " ")
      );
      return b;
    })
  );

  const locText = el(
    "p",
    { class: "muted", style: "font-size:0.8rem", "data-testid": "location-status" },
    user.location_set
      ? `Delivery times use your saved location (${Number(user.lat).toFixed(4)}, ${Number(user.lng).toFixed(4)}).`
      : `Delivery times use the ${user.city} city centre. Set your location for accurate ETAs.`
  );
  const locBtn = el(
    "button",
    {
      type: "button",
      class: "btn btn-secondary btn-sm",
      onclick: () => {
        if (!navigator.geolocation) {
          toast("Location is not available in this browser.", "warning");
          return;
        }
        setButtonLoading(locBtn, true, "Locating…");
        navigator.geolocation.getCurrentPosition(
          (pos) => {
            setButtonLoading(locBtn, false);
            location = { lat: pos.coords.latitude, lng: pos.coords.longitude };
            locText.textContent = `New location ${location.lat.toFixed(4)}, ${location.lng.toFixed(4)}: press Save to use it.`;
          },
          () => {
            setButtonLoading(locBtn, false);
            toast("Could not read your location (permission denied?).", "warning");
          },
          { enableHighAccuracy: false, timeout: 10000 }
        );
      },
    },
    "Use my current location"
  );

  const save = el("button", { type: "submit", class: "btn btn-primary" }, "Save profile");
  const form = el(
    "form",
    {
      class: "auth-form profile-form",
      novalidate: true,
      onsubmit: async (e) => {
        e.preventDefault();
        const allergens = [
          ...new Set([
            ...chosen,
            ...extra.value
              .split(",")
              .map((x) => x.trim().toLowerCase())
              .filter(Boolean),
          ]),
        ];
        const patch = { address: address.value.trim(), diet: diet.value, budget: Number(budget.value), allergens };
        if (!patch.address) return showError("Please enter a delivery address.");
        if (!Number.isFinite(patch.budget) || patch.budget <= 0) return showError("Budget must be a positive number.");
        if (location) Object.assign(patch, location);
        showError("");
        setButtonLoading(save, true, "Saving…");
        try {
          const profile = await api.updateProfile(patch);
          applyAuthenticatedProfile(profile);
          resetDiscoveryCache();
          toast("Profile saved. Genie and search now use it.", "success");
          if (profile.removed_from_cart?.length) {
            toast(`Removed from your cart (no longer safe): ${profile.removed_from_cart.join(", ")}`, "warning", 6000);
          }
        } catch (err) {
          showError(err.message || "Could not save your profile.");
        } finally {
          setButtonLoading(save, false);
        }
      },
    },
    errorBox,
    el("div", { class: "field" }, el("span", { class: "field-label" }, "Email"), el("div", {}, user.email || "")),
    el("div", { class: "field" }, el("span", { class: "field-label" }, "City"), el("div", {}, `${user.city} (sign up again to change city)`)),
    el("div", { class: "field" }, el("label", { class: "field-label", for: "profile-address" }, "Delivery address"), address),
    el("div", { class: "field" }, el("span", { class: "field-label" }, "Delivery location (for ETA)"), locText, locBtn),
    el(
      "div",
      { class: "auth-grid-2" },
      el("div", { class: "field" }, el("label", { class: "field-label", for: "profile-diet" }, "Diet"), diet),
      el("div", { class: "field" }, el("label", { class: "field-label", for: "profile-budget" }, "Per-order budget (₹)"), budget)
    ),
    el("div", { class: "field" }, el("span", { class: "field-label" }, "Allergies to block server-side"), chips, extra),
    save
  );

  function showError(msg) {
    errorBox.textContent = msg;
    errorBox.classList.toggle("hidden", !msg);
  }

  container.append(
    el(
      "div",
      { class: "view profile-view" },
      el("div", { class: "side-card profile-card" }, el("h2", {}, "Your profile"), el("p", { class: "muted" }, "These rules are enforced by the server on every search, cart and order, for Genie and for MCP clients."), form)
    )
  );
}
