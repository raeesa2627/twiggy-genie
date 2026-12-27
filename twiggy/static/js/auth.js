/* Authentication screens, cookie-only session restore, and logout. */
import { api } from "./api.js";
import { setState, resetSessionState } from "./state.js";
import { $, el, clear, setButtonLoading, attachImageFallback, toast } from "./utils.js";

const ALLERGEN_OPTIONS = ["peanut", "dairy", "gluten", "soy", "egg", "shellfish", "tree_nut"];
const CITY_OPTIONS = ["Bengaluru", "Mumbai", "Delhi", "Hyderabad", "Chennai", "Pune"];
const DIET_OPTIONS = [
  { value: "veg", label: "Vegetarian" },
  { value: "jain", label: "Jain" },
  { value: "eggetarian", label: "Eggetarian" },
  { value: "nonveg", label: "Non-Veg" },
];

let currentMode = "login";
let submitting = false;
let selectedAllergens = new Set();

function passwordField({ id, label, placeholder, autocomplete }) {
  const input = el("input", {
    id,
    class: "input input-with-action",
    type: "password",
    placeholder,
    autocomplete,
    required: true,
  });
  const toggleBtn = el(
    "button",
    {
      type: "button",
      class: "input-action",
      "aria-label": "Show password",
      "aria-pressed": "false",
      onclick: () => {
        const showing = input.type === "text";
        input.type = showing ? "password" : "text";
        toggleBtn.setAttribute("aria-pressed", String(!showing));
        toggleBtn.setAttribute("aria-label", showing ? "Show password" : "Hide password");
        toggleBtn.textContent = showing ? "Show" : "Hide";
        toggleBtn.style.width = "auto";
        toggleBtn.style.padding = "0 8px";
        toggleBtn.style.fontSize = "0.72rem";
        toggleBtn.style.fontWeight = "700";
      },
    },
    "Show"
  );
  toggleBtn.style.width = "auto";
  toggleBtn.style.padding = "0 8px";
  toggleBtn.style.fontSize = "0.72rem";
  toggleBtn.style.fontWeight = "700";

  return el(
    "div",
    { class: "field" },
    el("label", { class: "field-label", for: id }, label),
    el("div", { class: "input-wrap" }, input, toggleBtn)
  );
}

function showError(container, message) {
  clear(container);
  if (!message) {
    container.classList.add("hidden");
    return;
  }
  container.classList.remove("hidden");
  container.append(el("span", {}, message));
}

function renderLoginForm(onAuthenticated, initialMessage = "") {
  const errorBox = el("div", { class: "alert alert-error hidden", role: "alert" });
  if (initialMessage) showError(errorBox, initialMessage);

  const emailInput = el("input", {
    id: "login-email",
    class: "input",
    type: "email",
    placeholder: "you@example.com",
    autocomplete: "email",
    required: true,
  });
  const passWrap = passwordField({
    id: "login-password",
    label: "Password",
    placeholder: "Enter your password",
    autocomplete: "current-password",
  });
  const submitBtn = el("button", { type: "submit", class: "btn btn-primary btn-block" }, "Log in");

  const form = el(
    "form",
    {
      class: "auth-form",
      novalidate: true,
      onsubmit: async (e) => {
        e.preventDefault();
        if (submitting) return;
        const email = emailInput.value.trim();
        const password = $("login-password").value;
        if (!email || !email.includes("@")) {
          showError(errorBox, "Please enter a valid email address.");
          emailInput.focus();
          return;
        }
        if (!password) {
          showError(errorBox, "Please enter your password.");
          $("login-password").focus();
          return;
        }
        submitting = true;
        showError(errorBox, "");
        setButtonLoading(submitBtn, true, "Signing in...");
        try {
          const profile = await api.sessionLogin({ email, password });
          applyAuthenticatedProfile(profile);
          toast(`Welcome back to ${profile.city}.`, "success");
          onAuthenticated(profile);
        } catch (err) {
          showError(errorBox, err.message || "Could not log in. Please try again.");
        } finally {
          submitting = false;
          setButtonLoading(submitBtn, false);
        }
      },
    },
    errorBox,
    el(
      "div",
      { class: "field" },
      el("label", { class: "field-label", for: "login-email" }, "Email"),
      emailInput
    ),
    passWrap,
    submitBtn
  );

  return form;
}

function renderSignupForm(onAuthenticated) {
  selectedAllergens = new Set();
  const errorBox = el("div", { class: "alert alert-error hidden", role: "alert" });

  const emailInput = el("input", {
    id: "signup-email",
    class: "input",
    type: "email",
    placeholder: "you@example.com",
    autocomplete: "email",
    required: true,
  });
  const passWrap = passwordField({
    id: "signup-password",
    label: "Password",
    placeholder: "At least 8 characters",
    autocomplete: "new-password",
  });
  const addressInput = el("input", {
    id: "signup-address",
    class: "input",
    type: "text",
    placeholder: "Street, apartment or landmark",
    autocomplete: "street-address",
    required: true,
  });
  const dietSelect = el(
    "select",
    { id: "signup-diet", class: "select" },
    ...DIET_OPTIONS.map((d) => el("option", { value: d.value }, d.label))
  );
  const citySelect = el(
    "select",
    { id: "signup-city", class: "select" },
    ...CITY_OPTIONS.map((city) => el("option", { value: city }, city))
  );
  const budgetInput = el("input", {
    id: "signup-budget",
    class: "input",
    type: "number",
    min: "50",
    step: "10",
    value: "500",
    required: true,
  });

  const chips = el(
    "div",
    { class: "chip-group", role: "group", "aria-label": "Allergies to avoid" },
    ...ALLERGEN_OPTIONS.map((alg) => {
      const btn = el(
        "button",
        {
          type: "button",
          class: "chip",
          "aria-pressed": "false",
          onclick: () => {
            if (selectedAllergens.has(alg)) {
              selectedAllergens.delete(alg);
              btn.classList.remove("selected");
              btn.setAttribute("aria-pressed", "false");
            } else {
              selectedAllergens.add(alg);
              btn.classList.add("selected");
              btn.setAttribute("aria-pressed", "true");
            }
          },
        },
        alg.replace("_", " ")
      );
      return btn;
    })
  );

  const customAllergens = el("input", {
    id: "signup-allergens-extra",
    class: "input",
    type: "text",
    placeholder: "Optional: other allergies, comma separated",
  });

  const submitBtn = el("button", { type: "submit", class: "btn btn-primary btn-block" }, "Create account");

  const form = el(
    "form",
    {
      class: "auth-form",
      novalidate: true,
      onsubmit: async (e) => {
        e.preventDefault();
        if (submitting) return;
        const email = emailInput.value.trim();
        const password = $("signup-password").value;
        const address = addressInput.value.trim();
        const diet = dietSelect.value;
        const city = citySelect.value;
        const budget = Number(budgetInput.value);
        const extra = customAllergens.value
          .split(",")
          .map((x) => x.trim().toLowerCase())
          .filter(Boolean);
        const allergens = [...new Set([...selectedAllergens, ...extra])];

        if (!email || !email.includes("@")) {
          showError(errorBox, "Please enter a valid email address.");
          emailInput.focus();
          return;
        }
        if (password.length < 8) {
          showError(errorBox, "Password must be at least 8 characters long.");
          $("signup-password").focus();
          return;
        }
        if (!address) {
          showError(errorBox, "Please provide a delivery address.");
          addressInput.focus();
          return;
        }
        if (!Number.isFinite(budget) || budget <= 0) {
          showError(errorBox, "Budget must be a positive number.");
          budgetInput.focus();
          return;
        }

        submitting = true;
        showError(errorBox, "");
        setButtonLoading(submitBtn, true, "Creating account...");
        try {
          const profile = await api.sessionSignup({ email, password, address, diet, city, budget, allergens });
          applyAuthenticatedProfile(profile);
          toast(`Account created. Exploring safe picks in ${profile.city}.`, "success");
          onAuthenticated(profile);
        } catch (err) {
          showError(errorBox, err.message || "Could not create account.");
        } finally {
          submitting = false;
          setButtonLoading(submitBtn, false);
        }
      },
    },
    errorBox,
    el(
      "div",
      { class: "field" },
      el("label", { class: "field-label", for: "signup-email" }, "Email"),
      emailInput
    ),
    passWrap,
    el(
      "div",
      { class: "field" },
      el("label", { class: "field-label", for: "signup-address" }, "Delivery address"),
      addressInput
    ),
    el(
      "div",
      { class: "auth-grid-2" },
      el("div", { class: "field" }, el("label", { class: "field-label", for: "signup-diet" }, "Dietary preference"), dietSelect),
      el("div", { class: "field" }, el("label", { class: "field-label", for: "signup-city" }, "City"), citySelect)
    ),
    el(
      "div",
      { class: "field" },
      el("label", { class: "field-label", for: "signup-budget" }, "Per-order budget (₹)"),
      budgetInput
    ),
    el(
      "div",
      { class: "field" },
      el("span", { class: "field-label" }, "Allergies to block server-side"),
      chips,
      customAllergens
    ),
    submitBtn
  );

  return form;
}

function renderGoogleProfileForm(container, onAuthenticated) {
  const errorBox = el("div", { class: "alert alert-error hidden", role: "alert" });
  const address = el("input", {
    class: "input", type: "text", placeholder: "Delivery address", required: true
  });
  const diet = el("select", { class: "select" },
    ...DIET_OPTIONS.map((d) => el("option", { value: d.value }, d.label))
  );
  const city = el("select", { class: "select" },
    ...CITY_OPTIONS.map((c) => el("option", { value: c }, c))
  );
  const budget = el("input", {
    class: "input", type: "number", min: "50", value: "500", required: true
  });
  const allergens = new Set();

  const chips = el("div", { class: "chip-group" },
    ...ALLERGEN_OPTIONS.map((a) => {
      const btn = el("button", {
        type: "button", class: "chip",
        onclick: () => {
          if (allergens.has(a)) {
            allergens.delete(a);
            btn.classList.remove("selected");
          } else {
            allergens.add(a);
            btn.classList.add("selected");
          }
        }
      }, a.replace("_", " "));
      return btn;
    })
  );

  const submit = el("button", {
    type: "submit", class: "btn btn-primary btn-block"
  }, "Complete profile");

  const form = el("form", {
    class: "auth-form",
    onsubmit: async (e) => {
      e.preventDefault();
      if (submitting) return;

      if (!address.value.trim() || Number(budget.value) <= 0) {
        showError(errorBox, "Enter a delivery address and valid budget.");
        return;
      }

      submitting = true;
      setButtonLoading(submit, true, "Creating account...");

      try {
        const response = await fetch("/api/auth/google/complete", {
          method: "POST",
          credentials: "same-origin",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            address: address.value.trim(),
            diet: diet.value,
            city: city.value,
            budget: Number(budget.value),
            allergens: [...allergens]
          })
        });

        const data = await response.json();
        if (!response.ok) throw new Error(data.error || "Could not complete signup.");

        applyAuthenticatedProfile(data);
        history.replaceState({}, "", "/");
        toast(`Welcome to Twiggy Genie, ${data.city}.`, "success");
        onAuthenticated(data);
      } catch (err) {
        showError(errorBox, err.message || "Signup failed.");
      } finally {
        submitting = false;
        setButtonLoading(submit, false);
      }
    }
  },
    errorBox,
    el("div", { class: "field" },
      el("label", { class: "field-label" }, "Delivery address"), address),
    el("div", { class: "auth-grid-2" },
      el("div", { class: "field" },
        el("label", { class: "field-label" }, "Diet"), diet),
      el("div", { class: "field" },
        el("label", { class: "field-label" }, "City"), city)),
    el("div", { class: "field" },
      el("label", { class: "field-label" }, "Per-order budget (₹)"), budget),
    el("div", { class: "field" },
      el("span", { class: "field-label" }, "Allergies to avoid"), chips),
    submit
  );

  clear(container);
  container.append(
    el("h2", {}, "Complete your taste profile"),
    el("p", {}, "Google verified your email. Add your delivery preferences to continue."),
    form
  );
}

export function applyAuthenticatedProfile(profile) {
  setState({
    authChecked: true,
    user: {
      email: profile.email || "",
      diet: profile.diet,
      allergens: profile.allergens || [],
      city: profile.city,
      budget: profile.budget,
      address: profile.address || "",
      lat: profile.lat,
      lng: profile.lng,
      location_set: !!profile.location_set,
    },
    cart: profile.cart || { items: [], total: 0 },
    csrfToken: profile.csrf_token || "",
  });
}

export function renderAuthView(container, { mode = currentMode, message = "", onAuthenticated }) {
  currentMode = mode;
  clear(container);
  const params = new URLSearchParams(location.search);
  const googleError = params.get("google_error");

  if (params.get("google_profile") === "required") {
    renderGoogleProfileForm(container, onAuthenticated);
    return;
  }

  if (!message && googleError) {
    const errors = {
      invalid_state: "Login session expired. Please try Google sign-in again.",
      cancelled: "Google sign-in was cancelled.",
      account_exists: "This email already has a password account. Log in with your password.",
      verification_failed: "Google verification failed. Please try again."
    };
    message = errors[googleError] || "Google sign-in failed.";
    history.replaceState({}, "", "/");
  }

  const heroImg = attachImageFallback(
    el("img", {
      class: "auth-showcase-img",
      src: "/static/assets/images/auth-hero.jpg",
      alt: "Curated Indian dishes on dark charcoal slate with warm lighting",
    })
  );

  const showcase = el(
    "aside",
    { class: "auth-showcase" },
    heroImg,
    el("div", { class: "auth-showcase-scrim", "aria-hidden": "true" }),
    el(
      "div",
      { class: "auth-showcase-top" },
      el(
        "div",
        { class: "brand" },
        el("span", { class: "brand-mark", "aria-hidden": "true" }, "T"),
        el("span", {}, "Twiggy ", el("span", { class: "brand-accent" }, "Genie"))
      )
    ),
    el(
      "div",
      { class: "auth-showcase-bottom" },
      el("h1", { class: "auth-tagline" }, "Dinner crafted by ", el("span", {}, "AI."), " Protected by rules."),
      el(
        "p",
        { class: "auth-lead" },
        "Tell Genie what you crave. Every dish, allergen rule, budget check, and order confirmation is verified strictly by the server before anything reaches the kitchen."
      ),
      el(
        "div",
        { class: "auth-trust-row" },
        el("span", { class: "badge badge-accent" }, "Allergen-safe"),
        el("span", { class: "badge badge-neutral" }, "Diet-enforced"),
        el("span", { class: "badge badge-neutral" }, "HttpOnly session"),
        el("span", { class: "badge badge-neutral" }, "2-step > ₹2,000")
      )
    )
  );

  const tabLogin = el(
    "button",
    {
      type: "button",
      class: `auth-tab ${currentMode === "login" ? "active" : ""}`,
      onclick: () => renderAuthView(container, { mode: "login", onAuthenticated }),
    },
    "Log in"
  );
  const tabSignup = el(
    "button",
    {
      type: "button",
      class: `auth-tab ${currentMode === "signup" ? "active" : ""}`,
      onclick: () => renderAuthView(container, { mode: "signup", onAuthenticated }),
    },
    "Sign up"
  );

  const cardHeader = el(
    "div",
    { class: "auth-card-header" },
    el("h2", {}, currentMode === "login" ? "Welcome back" : "Create your taste profile"),
    el(
      "p",
      {},
      currentMode === "login"
        ? "Sign in with your Twiggy Genie account to continue."
        : "Your dietary preference and allergies are enforced on every order."
    )
  );

  const formNode =
    currentMode === "login"
      ? renderLoginForm(onAuthenticated, message)
      : renderSignupForm(onAuthenticated);

  const googleButton = el(
    "button",
    {
      type: "button",
      class: "btn btn-google btn-block",
      onclick: () => {
        location.href = "/api/auth/google";
      }
    },
    "Continue with Google"
  );

  const googleSection = el(
    "div",
    { class: "auth-form" },
    el("div", { class: "auth-security-note" }, "Or continue with"),
    googleButton
  );
  const card = el(
    "div",
    { class: "auth-card" },
    cardHeader,
    el("div", { class: "auth-tabs", role: "tablist" }, tabLogin, tabSignup),
    formNode,
    googleSection,
    el(
      "p",
      { class: "auth-security-note" },
      "Protected with HttpOnly session cookies, CSRF tokens, and server-side validation."
    )
  );

  const panel = el("section", { class: "auth-panel" }, card);
  container.append(el("div", { class: "auth-view" }, showcase, panel));
}

export async function restoreSession() {
  try {
    const profile = await api.me();
    applyAuthenticatedProfile(profile);
    return profile;
  } catch {
    resetSessionState();
    return null;
  }
}

export async function performLogout() {
  try {
    await api.logout();
    toast("You have been logged out.", "info");
  } catch (err) {
    // Still clear client view if token already expired
    if (err.status !== 401) {
      toast(err.message || "Logout encountered an issue.", "warning");
    }
  } finally {
    resetSessionState();
  }
}
