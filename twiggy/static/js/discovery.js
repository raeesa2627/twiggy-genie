/* Restaurant Discovery, AI Search Bar, Filters, Restaurant & Dish Cards, Menu Modal. */
import { api } from "./api.js";
import { getState, setState } from "./state.js";
import {
  $,
  el,
  clear,
  cuisineImage,
  attachImageFallback,
  formatINR,
  formatPriceBand,
  spiceLabel,
  debounce,
  toast,
  setButtonLoading,
} from "./utils.js";
import { addDishToCart, findCartQty } from "./cart.js";

const SUGGESTED_SEARCHES = [
  "Spicy veg under ₹300",
  "Biryani delivered in 30 min",
  "High-rated South Indian",
  "Healthy dinner options",
];

let discoveryLoading = false;
let discoveryError = "";
let menuLoading = false;
let dishCuisineMap = new Map(); // restaurant_id -> cuisine (from real /api/restaurants response)
let bootedForUser = null;

function vegDot(vegType) {
  const cls = vegType === "nonveg" ? "veg-dot nonveg" : vegType === "egg" ? "veg-dot egg" : "veg-dot";
  const title = vegType === "nonveg" ? "Non-veg" : vegType === "egg" ? "Eggetarian" : "Vegetarian";
  return el("span", { class: cls, title, "aria-label": title });
}

function renderSkeletons(count = 6) {
  return el(
    "div",
    { class: "card-grid", "aria-busy": "true", "aria-label": "Loading restaurants" },
    ...Array.from({ length: count }, () =>
      el(
        "div",
        { class: "skeleton-card" },
        el("div", { class: "skeleton skeleton-media" }),
        el(
          "div",
          { class: "skeleton-body" },
          el("div", { class: "skeleton skeleton-line" }),
          el("div", { class: "skeleton skeleton-line short" }),
          el("div", { class: "skeleton skeleton-line" })
        )
      )
    )
  );
}

export function resetDiscoveryCache() {
  bootedForUser = null;
  discoveryError = "";
  dishCuisineMap = new Map();
}

export async function loadDiscovery(force = false) {
  const state = getState();
  if (!state.user) return;
  const userKey = `${state.user.email}|${state.user.city}|${state.user.diet}|${state.user.budget}`;
  if (!force && bootedForUser === userKey && state.restaurants.length) return;

  discoveryLoading = true;
  discoveryError = "";
  bootedForUser = userKey;
  rerenderDiscoveryIfVisible();

  try {
    const [restRes, dishRes] = await Promise.all([
      api.restaurants(),
      api.search({ ...state.filters, limit: 24 }),
    ]);
    const restaurants = restRes.restaurants || [];
    dishCuisineMap = new Map(restaurants.map((r) => [r.id, r.cuisine]));
    setState({ restaurants, dishes: dishRes.items || [] });
  } catch (err) {
    if (err.status !== 401) {
      discoveryError = err.message || "Failed to load restaurants.";
    }
  } finally {
    discoveryLoading = false;
    rerenderDiscoveryIfVisible();
  }
}

async function runDishSearch() {
  const state = getState();
  if (!state.user) return;
  discoveryLoading = true;
  discoveryError = "";
  rerenderDiscoveryIfVisible();
  try {
    const res = await api.search({ ...state.filters, limit: 24 });
    setState({ dishes: res.items || [] });
  } catch (err) {
    if (err.status !== 401) {
      discoveryError = err.message || "Search failed.";
    }
  } finally {
    discoveryLoading = false;
    rerenderDiscoveryIfVisible();
  }
}

const debouncedSearch = debounce(runDishSearch, 280);

function updateFilter(patch, immediate = false) {
  const next = { ...getState().filters, ...patch };
  setState({ filters: next });
  if (immediate) runDishSearch();
  else debouncedSearch();
}

export function getRestaurantCuisine(restaurantId, fallback = "") {
  return dishCuisineMap.get(restaurantId) || fallback;
}

export async function openRestaurantMenu(restaurantId) {
  menuLoading = true;
  setState({ activeMenu: { loading: true, restaurantId, restaurant: null, items: [], error: "" } });
  try {
    const data = await api.menu(restaurantId);
    setState({ activeMenu: { loading: false, restaurantId, restaurant: data.restaurant, items: data.items || [], error: "" } });
  } catch (err) {
    setState({ activeMenu: { loading: false, restaurantId, restaurant: null, items: [], error: err.message || "Could not load menu." } });
  } finally {
    menuLoading = false;
  }
}

function buildDishCard(dish, { restaurantClosed = false } = {}) {
  const qty = findCartQty(dish.dish_id);
  const cuisine = dish.cuisine || getRestaurantCuisine(dish.restaurant_id);
  const thumb = attachImageFallback(
    el("img", {
      class: "dish-thumb",
      src: cuisineImage(cuisine),
      alt: `${dish.name}`,
      loading: "lazy",
    })
  );

  const addBtn = el(
    "button",
    {
      type: "button",
      class: qty > 0 ? "btn btn-secondary btn-sm" : "btn btn-primary btn-sm",
      disabled: restaurantClosed,
      onclick: async (e) => {
        const btn = e.currentTarget;
        setButtonLoading(btn, true, "...");
        await addDishToCart(dish.dish_id, qty + 1, dish.name);
        setButtonLoading(btn, false);
      },
    },
    restaurantClosed ? "Closed" : qty > 0 ? `In cart (${qty}) +` : "Add"
  );

  const tags = [
    el("span", { class: dish.spice_level >= 4 ? "badge badge-accent" : "badge badge-neutral" }, spiceLabel(dish.spice_level)),
  ];
  if (dish.jain_friendly) tags.push(el("span", { class: "badge badge-success" }, "Jain"));
  if (typeof dish.eta_minutes === "number") tags.push(el("span", { class: "badge badge-neutral" }, `${dish.eta_minutes} min`));
  if (typeof dish.rating === "number") tags.push(el("span", { class: "badge badge-neutral" }, `★ ${dish.rating.toFixed(1)}`));

  return el(
    "article",
    { class: "dish-card" },
    thumb,
    el(
      "div",
      { class: "dish-info" },
      el("div", { class: "dish-title-row" }, el("h3", { class: "dish-name" }, dish.name), vegDot(dish.veg_type)),
      el("div", { class: "dish-rest" }, dish.restaurant),
      el("div", { class: "dish-tags" }, ...tags),
      dish.allergens?.length
        ? el("div", { class: "subtle", style: "font-size:0.7rem" }, `Contains: ${dish.allergens.join(", ")}`)
        : el("div", { class: "subtle", style: "font-size:0.7rem" }, "No listed allergens"),
      el("div", { class: "dish-footer" }, el("span", { class: "dish-price" }, formatINR(dish.price)), addBtn)
    )
  );
}

function buildRestaurantCard(r) {
  const img = attachImageFallback(
    el("img", {
      src: cuisineImage(r.cuisine),
      alt: `${r.name} — ${r.cuisine}`,
      loading: "lazy",
    })
  );

  return el(
    "button",
    {
      type: "button",
      class: "rest-card",
      onclick: () => openRestaurantMenu(r.id),
      "aria-label": `Open menu for ${r.name}`,
    },
    el(
      "div",
      { class: "rest-media" },
      img,
      el("div", { class: "rest-media-scrim", "aria-hidden": "true" }),
      el(
        "div",
        { class: "rest-top-badges" },
        el("span", { class: r.is_open ? "badge badge-success" : "badge badge-error" }, r.is_open ? "Open" : "Closed"),
        el("span", { class: "badge badge-neutral" }, formatPriceBand(r.price_band))
      ),
      typeof r.rating === "number" ? el("span", { class: "rest-rating-pill" }, `★ ${r.rating.toFixed(1)}`) : null
    ),
    el(
      "div",
      { class: "rest-body" },
      el("h3", { class: "rest-name" }, r.name),
      el(
        "div",
        { class: "rest-meta" },
        el("span", {}, r.cuisine),
        el("span", {}, "•"),
        el("span", {}, r.open_hours || "Hours unavailable")
      ),
      el(
        "div",
        { class: "rest-footer" },
        el("span", {}, typeof r.eta_minutes === "number" ? `${r.eta_minutes} min est.` : "ETA on dish"),
        el("span", { class: "badge badge-accent" }, `${r.safe_dish_count} safe dishes`)
      )
    )
  );
}

function computeCuisineCounts(restaurants) {
  const map = new Map();
  for (const r of restaurants) {
    if (!r.cuisine) continue;
    map.set(r.cuisine, (map.get(r.cuisine) || 0) + 1);
  }
  return [...map.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
}

function rerenderDiscoveryIfVisible() {
  const state = getState();
  if (state.user && state.view === "discover") {
    const main = $("app-main");
    if (main) renderDiscoveryView(main, state, { onAskGenie: null });
  }
}

export function renderDiscoveryView(container, state, { onAskGenie } = {}) {
  if (onAskGenie) container._onAskGenie = onAskGenie;
  const askGenie = onAskGenie || container._onAskGenie;

  clear(container);
  const { user, restaurants, dishes, filters } = state;

  // Trigger initial load lazily if needed
  if (!bootedForUser && !discoveryLoading) {
    loadDiscovery();
  }

  // Hero + AI Search
  const searchInput = el("input", {
    id: "hero-search-input",
    type: "search",
    value: filters.query,
    placeholder: "Search dishes or restaurants, or ask Genie for a craving…",
    "aria-label": "Search dishes or ask Genie",
  });

  const searchForm = el(
    "form",
    {
      class: "hero-search",
      onsubmit: (e) => {
        e.preventDefault();
        updateFilter({ query: searchInput.value.trim() }, true);
      },
    },
    searchInput,
    el("button", { type: "submit", class: "btn btn-primary" }, "Search"),
    el(
      "button",
      {
        type: "button",
        class: "btn btn-secondary",
        onclick: () => {
          const text = searchInput.value.trim();
          if (askGenie) askGenie(text || "Suggest something delicious within my budget.");
        },
      },
      "Ask Genie"
    )
  );

  const heroImg = attachImageFallback(
    el("img", {
      class: "hero-img",
      src: "/static/assets/images/hero-banner.jpg",
      alt: "Dark editorial spread of Indian dishes with warm lighting",
    })
  );

  const hero = el(
    "section",
    { class: "hero" },
    heroImg,
    el("div", { class: "hero-scrim", "aria-hidden": "true" }),
    el(
      "div",
      { class: "hero-content" },
      el("span", { class: "badge badge-accent", style: "align-self:flex-start" }, `Safe picks in ${user.city} · ${formatINR(user.budget)} budget`),
      el("h1", { class: "hero-title" }, "What are you ", el("span", {}, "craving"), " tonight?"),
      el(
        "p",
        { class: "hero-sub" },
        `Filtered automatically for your ${user.diet} diet${user.allergens?.length ? ` and avoiding ${user.allergens.join(", ")}` : ""}.`
      ),
      searchForm,
      el(
        "div",
        { class: "hero-suggestions" },
        ...SUGGESTED_SEARCHES.map((prompt) =>
          el(
            "button",
            {
              type: "button",
              class: "suggestion-pill",
              onclick: () => {
                if (askGenie) askGenie(prompt);
              },
            },
            prompt
          )
        )
      )
    )
  );

  // Cuisine strip from actual backend catalog
  const cuisines = computeCuisineCounts(restaurants);
  const cuisineSection = el(
    "section",
    { class: "section-block" },
    el(
      "div",
      { class: "section-header" },
      el("div", {}, el("h2", {}, "Explore by cuisine"), el("p", {}, `Live kitchens delivering in ${user.city}`)),
      filters.cuisine
        ? el(
            "button",
            {
              type: "button",
              class: "btn btn-ghost btn-sm",
              onclick: () => updateFilter({ cuisine: "" }, true),
            },
            "Clear cuisine"
          )
        : null
    ),
    cuisines.length
      ? el(
          "div",
          { class: "cuisine-strip" },
          ...cuisines.map(([name, count]) =>
            el(
              "button",
              {
                type: "button",
                class: `cuisine-card ${filters.cuisine === name ? "active" : ""}`,
                onclick: () => updateFilter({ cuisine: filters.cuisine === name ? "" : name }, true),
              },
              attachImageFallback(el("img", { src: cuisineImage(name), alt: name, loading: "lazy" })),
              el(
                "div",
                { class: "cuisine-card-overlay" },
                el("span", { class: "cuisine-card-name" }, name),
                el("span", { class: "cuisine-card-count" }, `${count} kitchens`)
              )
            )
          )
        )
      : el("p", { class: "muted" }, discoveryLoading ? "Loading cuisines…" : "No cuisines found in this city.")
  );

  // Filter bar
  const vegBtn = el(
    "button",
    {
      type: "button",
      class: `filter-toggle ${filters.vegOnly ? "active" : ""}`,
      "aria-pressed": String(filters.vegOnly),
      onclick: () => updateFilter({ vegOnly: !filters.vegOnly }, true),
    },
    "Veg only"
  );
  const spicyBtn = el(
    "button",
    {
      type: "button",
      class: `filter-toggle spice ${Number(filters.minSpice) >= 4 ? "active" : ""}`,
      "aria-pressed": String(Number(filters.minSpice) >= 4),
      onclick: () => updateFilter({ minSpice: Number(filters.minSpice) >= 4 ? 1 : 4 }, true),
    },
    "Spicy (4+)"
  );
  const priceSelect = el(
    "select",
    {
      class: "filter-select",
      "aria-label": "Max price",
      onchange: (e) => updateFilter({ maxPrice: e.target.value }, true),
    },
    el("option", { value: "", selected: !filters.maxPrice }, `Default (${formatINR(user.budget)})`),
    el("option", { value: "250", selected: filters.maxPrice === "250" }, "Under ₹250"),
    el("option", { value: "400", selected: filters.maxPrice === "400" }, "Under ₹400"),
    el("option", { value: "600", selected: filters.maxPrice === "600" }, "Under ₹600"),
    el("option", { value: "1000", selected: filters.maxPrice === "1000" }, "Under ₹1,000")
  );
  const etaSelect = el(
    "select",
    {
      class: "filter-select",
      "aria-label": "Max delivery time",
      onchange: (e) => updateFilter({ maxEta: e.target.value }, true),
    },
    el("option", { value: "", selected: !filters.maxEta }, "Any ETA"),
    el("option", { value: "25", selected: filters.maxEta === "25" }, "≤ 25 min"),
    el("option", { value: "35", selected: filters.maxEta === "35" }, "≤ 35 min"),
    el("option", { value: "45", selected: filters.maxEta === "45" }, "≤ 45 min")
  );
  const ratingSelect = el(
    "select",
    {
      class: "filter-select",
      "aria-label": "Minimum rating",
      onchange: (e) => updateFilter({ minRating: Number(e.target.value) }, true),
    },
    el("option", { value: "0", selected: !filters.minRating }, "Any rating"),
    el("option", { value: "4", selected: Number(filters.minRating) === 4 }, "4.0+ ★"),
    el("option", { value: "4.5", selected: Number(filters.minRating) === 4.5 }, "4.5+ ★")
  );
  const resetBtn = el(
    "button",
    {
      type: "button",
      class: "btn btn-ghost btn-sm",
      onclick: () => {
        setState({
          filters: { query: "", cuisine: "", vegOnly: false, maxPrice: "", minSpice: 1, maxEta: "", minRating: 0 },
        });
        runDishSearch();
      },
    },
    "Reset"
  );

  // Popular dishes / search results
  const dishesContent = discoveryError
    ? el(
        "div",
        { class: "state-card" },
        el("h3", {}, "Couldn't load dishes"),
        el("p", {}, discoveryError),
        el("button", { type: "button", class: "btn btn-primary", onclick: () => loadDiscovery(true) }, "Retry")
      )
    : discoveryLoading && !dishes.length
    ? renderSkeletons(6)
    : dishes.length
    ? el("div", { class: "dish-grid" }, ...dishes.map((d) => buildDishCard(d)))
    : el(
        "div",
        { class: "state-card" },
        el("h3", {}, "No dishes match those filters"),
        el("p", {}, "Try broadening your price, ETA, or spice filter, or ask Genie for safe alternatives."),
        el(
          "div",
          { style: "display:flex;gap:10px;flex-wrap:wrap;justify-content:center" },
          el(
            "button",
            {
              type: "button",
              class: "btn btn-secondary",
              onclick: () => {
                setState({
                  filters: { query: "", cuisine: "", vegOnly: false, maxPrice: "", minSpice: 1, maxEta: "", minRating: 0 },
                });
                runDishSearch();
              },
            },
            "Reset filters"
          ),
          el(
            "button",
            {
              type: "button",
              class: "btn btn-primary",
              onclick: () => askGenie && askGenie(filters.query || "Find safe alternatives for me"),
            },
            "Ask Genie"
          )
        )
      );

  const dishesSection = el(
    "section",
    { class: "section-block" },
    el(
      "div",
      { class: "section-header" },
      el(
        "div",
        {},
        el("h2", {}, filters.query || filters.cuisine ? "Matching safe dishes" : "Top safe dishes right now"),
        el("p", {}, `${dishes.length} verified open-kitchen picks matching your profile`)
      )
    ),
    el("div", { class: "filter-bar" }, vegBtn, spicyBtn, priceSelect, etaSelect, ratingSelect, resetBtn),
    dishesContent
  );

  // Restaurants list (filtered by cuisine & query if active)
  const qLower = (filters.query || "").toLowerCase();
  const visibleRestaurants = restaurants.filter((r) => {
    if (filters.cuisine && r.cuisine !== filters.cuisine) return false;
    if (qLower && !(r.name + " " + r.cuisine).toLowerCase().includes(qLower)) return false;
    return true;
  });

  const restSection = el(
    "section",
    { class: "section-block" },
    el(
      "div",
      { class: "section-header" },
      el(
        "div",
        {},
        el("h2", {}, filters.cuisine ? `${filters.cuisine} kitchens` : `Kitchens in ${user.city}`),
        el("p", {}, `${visibleRestaurants.length} restaurants • Tap any kitchen to browse its safe menu`)
      )
    ),
    discoveryLoading && !restaurants.length
      ? renderSkeletons(6)
      : visibleRestaurants.length
      ? el("div", { class: "card-grid" }, ...visibleRestaurants.map(buildRestaurantCard))
      : el(
          "div",
          { class: "state-card" },
          el("h3", {}, "No restaurants match"),
          el("p", {}, "Clear your search or cuisine filter to see all kitchens in your city.")
        )
  );

  container.append(el("div", { class: "view discover-view" }, hero, cuisineSection, dishesSection, restSection));
}

export function renderMenuModal(container, state) {
  clear(container);
  const active = state.activeMenu;
  if (!active) return;

  const close = () => setState({ activeMenu: null });

  const body = active.loading
    ? el("div", { class: "state-card" }, el("div", { class: "spinner spinner-lg" }), el("p", {}, "Loading safe menu…"))
    : active.error
    ? el(
        "div",
        { class: "state-card" },
        el("h3", {}, "Could not load menu"),
        el("p", {}, active.error),
        el("button", { type: "button", class: "btn btn-primary", onclick: () => openRestaurantMenu(active.restaurantId) }, "Retry")
      )
    : active.items.length
    ? el(
        "div",
        { class: "dish-grid" },
        ...active.items.map((d) => buildDishCard(d, { restaurantClosed: !active.restaurant?.is_open }))
      )
    : el(
        "div",
        { class: "state-card" },
        el("h3", {}, "No safe dishes here"),
        el("p", {}, "All dishes from this kitchen conflict with your dietary preference or allergen settings.")
      );

  const r = active.restaurant;
  const header = r
    ? el(
        "div",
        { class: "modal-profile-hero" },
        attachImageFallback(el("img", { src: cuisineImage(r.cuisine), alt: `${r.name} — ${r.cuisine}` })),
        el("div", { class: "modal-profile-hero-scrim", "aria-hidden": "true" }),
        el(
          "div",
          { class: "modal-profile-hero-content" },
          el(
            "div",
            { class: "rest-meta" },
            el("span", { class: r.is_open ? "badge badge-success" : "badge badge-error" }, r.is_open ? "Open now" : "Closed"),
            el("span", { class: "badge badge-accent" }, r.cuisine),
            el("span", { class: "badge badge-neutral" }, formatPriceBand(r.price_band)),
            typeof r.rating === "number" ? el("span", { class: "badge badge-neutral" }, `★ ${r.rating.toFixed(1)}`) : null
          ),
          el("h2", { style: "font-size:var(--text-2xl)" }, r.name),
          el(
            "div",
            { class: "rest-meta" },
            el("span", {}, r.city),
            el("span", {}, "•"),
            el("span", {}, `Hours: ${r.open_hours || "N/A"}`),
            typeof r.eta_minutes === "number" ? el("span", {}, `• ~${r.eta_minutes} min est.`) : null,
            el("span", {}, `• ${r.safe_dish_count} safe dishes`)
          )
        ),
        el(
          "button",
          {
            type: "button",
            class: "btn btn-secondary btn-sm",
            style: "position:relative;z-index:2",
            "aria-label": "Close menu",
            onclick: close,
          },
          "Close"
        )
      )
    : el(
        "div",
        { class: "modal-header" },
        el("h2", { style: "font-size:var(--text-xl)" }, "Restaurant menu"),
        el("button", { type: "button", class: "btn btn-ghost btn-sm", "aria-label": "Close menu", onclick: close }, "Close")
      );

  const backdrop = el(
    "div",
    {
      class: "modal-backdrop",
      role: "dialog",
      "aria-modal": "true",
      onclick: (e) => {
        if (e.target === backdrop) close();
      },
    },
    el(
      "div",
      { class: "modal-panel" },
      header,
      el("div", { class: "modal-body" }, body),
      el(
        "div",
        { class: "modal-footer" },
        el("button", { type: "button", class: "btn btn-secondary", onclick: close }, "Done"),
        el(
          "button",
          {
            type: "button",
            class: "btn btn-primary",
            onclick: () => {
              close();
              setState({ cartOpen: true });
            },
          },
          "View cart"
        )
      )
    )
  );

  container.append(backdrop);
}
