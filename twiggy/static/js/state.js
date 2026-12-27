/* Lightweight reactive client store.
 * Security: never stores passwords or bearer tokens.
 */
const initialState = () => ({
  authChecked: false,
  user: null,          // { email, diet, allergens, city, budget, address, cart }
  csrfToken: "",       // Server-issued CSRF token (not a session token)
  view: "discover",    // "discover" | "chat" | "orders"
  cart: { items: [], total: 0 },
  cartOpen: false,
  restaurants: [],
  dishes: [],
  activeMenu: null,    // { restaurant, items }
  filters: {
    query: "",
    cuisine: "",
    vegOnly: false,
    maxPrice: "",
    minSpice: 1,
    maxEta: "",
    minRating: 0,
  },
  chatMessages: [],
  chatBusy: false,
  orders: [],
  activeOrder: null,
  preview: null,
  pendingConfirm: null,
});

let state = initialState();
const listeners = new Set();

export function getState() {
  return state;
}

export function setState(patch) {
  state = { ...state, ...(typeof patch === "function" ? patch(state) : patch) };
  for (const fn of listeners) fn(state);
}

export function resetSessionState() {
  state = { ...initialState(), authChecked: true };
  for (const fn of listeners) fn(state);
}

export function subscribe(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}
