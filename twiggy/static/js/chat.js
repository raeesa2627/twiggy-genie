/* Genie AI conversational assistant (NDJSON streaming over cookie-auth /chat). */
import { api } from "./api.js";
import { getState, setState } from "./state.js";
import { $, el, clear, formatINR, spiceLabel, setButtonLoading } from "./utils.js";
import { addDishToCart } from "./cart.js";

const PROMPT_SUGGESTIONS = [
  "Find spicy vegetarian food under ₹300.",
  "Order dinner without peanuts.",
  "Find food delivered within 30 minutes.",
  "Show affordable restaurants nearby.",
];

let pendingStreamController = null;
let lastPromptText = "";

function extractDishRecs(tools) {
  const seen = new Set();
  const out = [];
  for (const t of tools || []) {
    if (!["search_restaurants", "get_menu"].includes(t.tool)) continue;
    const raw = t.result?.result || t.result;
    const arr = Array.isArray(raw) ? raw : [];
    for (const d of arr) {
      if (!d || !d.dish_id || seen.has(d.dish_id)) continue;
      seen.add(d.dish_id);
      out.push(d);
      if (out.length >= 6) return out;
    }
  }
  return out;
}

function appendMessage(msg) {
  setState((s) => ({ chatMessages: [...s.chatMessages, msg] }));
}

function updateLastAssistant(updater) {
  setState((s) => {
    const list = [...s.chatMessages];
    const idx = list.length - 1;
    if (idx < 0 || list[idx].role !== "assistant") return {};
    list[idx] = updater(list[idx]);
    return { chatMessages: list };
  });
}

export async function sendChatMessage(rawText) {
  const text = (rawText || "").trim();
  if (!text || getState().chatBusy) return;
  lastPromptText = text;

  setState({ chatBusy: true });
  appendMessage({ role: "user", text, ts: Date.now() });
  appendMessage({ role: "assistant", text: "", tools: [], loading: true, error: false, ts: Date.now() });

  pendingStreamController = new AbortController();
  let gotReply = false;

  try {
    await api.streamChat(text, {
      signal: pendingStreamController.signal,
      onEvent: (ev) => {
        if (ev.tool) {
          updateLastAssistant((m) => ({
            ...m,
            tools: [...(m.tools || []), { tool: ev.tool, args: ev.args || {}, result: ev.result || {} }],
          }));
        }
        if (ev.reply !== undefined && ev.reply !== null) {
          gotReply = true;
          updateLastAssistant((m) => ({
            ...m,
            text: m.text ? `${m.text}\n${ev.reply}` : String(ev.reply),
            loading: false,
          }));
        }
        if (ev.cart && Array.isArray(ev.cart.items)) {
          setState({ cart: ev.cart });
        }
      },
    });
    if (!gotReply) {
      updateLastAssistant((m) => ({
        ...m,
        text: m.text || "Done. Let me know if you'd like to adjust anything.",
        loading: false,
      }));
    }
  } catch (err) {
    if (err.name === "AbortError") {
      updateLastAssistant((m) => ({ ...m, text: "Request cancelled.", loading: false }));
    } else if (err.status !== 401) {
      updateLastAssistant((m) => ({
        ...m,
        text: err.message || "Genie ran into an issue. Please try again.",
        error: true,
        retryPrompt: text,
        loading: false,
      }));
    }
  } finally {
    pendingStreamController = null;
    setState({ chatBusy: false });
    scrollChatBottom();
  }
}

function scrollChatBottom() {
  requestAnimationFrame(() => {
    const log = $("chat-messages");
    if (log) log.scrollTop = log.scrollHeight;
  });
}

function renderToolTrace(tools) {
  if (!tools || !tools.length) return null;
  const hasError = tools.some((t) => t.result && t.result.error);
  const names = [...new Set(tools.map((t) => t.tool))].join(", ");
  return el(
    "details",
    { class: "tool-trace", open: true },
    el(
      "summary",
      {},
      el("span", {}, `${tools.length} tool call${tools.length > 1 ? "s" : ""}: ${names}`),
      el("span", { class: hasError ? "badge badge-error" : "badge badge-success" }, hasError ? "Error" : "Verified")
    ),
    el(
      "div",
      { class: "tool-trace-body" },
      ...tools.map((t) =>
        el(
          "div",
          { style: "margin-bottom:8px" },
          el("strong", {}, `${t.tool}`),
          ` ${JSON.stringify(t.args)}\n→ ${t.result?.error ? `ERROR: ${t.result.error}` : "OK"}`
        )
      )
    )
  );
}

function renderRecCards(dishes) {
  if (!dishes.length) return null;
  return el(
    "div",
    { class: "chat-recs" },
    ...dishes.map((d) =>
      el(
        "div",
        { class: "chat-rec-card" },
        el("div", { class: "chat-rec-name" }, d.name),
        el("div", { class: "chat-rec-meta" }, `${d.restaurant} · ${spiceLabel(d.spice_level)} · ${d.eta_minutes} min`),
        el(
          "div",
          { class: "chat-rec-footer" },
          el("strong", {}, formatINR(d.price)),
          el(
            "button",
            {
              type: "button",
              class: "btn btn-primary btn-sm",
              onclick: async (e) => {
                const btn = e.currentTarget;
                setButtonLoading(btn, true, "...");
                await addDishToCart(d.dish_id, 1, d.name);
                setButtonLoading(btn, false);
              },
            },
            "Add"
          )
        )
      )
    )
  );
}

export function renderChatView(container, state) {
  clear(container);
  const { user, chatMessages, chatBusy } = state;

  const msgList = el("div", { id: "chat-messages", class: "chat-messages", role: "log", "aria-live": "polite" });

  if (!chatMessages.length) {
    msgList.append(
      el(
        "div",
        { class: "chat-empty" },
        el("div", { class: "genie-avatar", style: "width:54px;height:54px;font-size:1.3rem" }, "G"),
        el("h3", {}, "Ask Genie for dinner"),
        el(
          "p",
          {},
          `Every recommendation respects your ${user.diet} diet, ${formatINR(user.budget)} budget${user.allergens?.length ? `, and avoids ${user.allergens.join(", ")}` : ""}. Orders always wait for your explicit yes.`
        ),
        el(
          "div",
          { class: "chip-group", style: "justify-content:center" },
          ...PROMPT_SUGGESTIONS.map((p) =>
            el(
              "button",
              { type: "button", class: "prompt-btn", onclick: () => sendChatMessage(p) },
              p
            )
          )
        )
      )
    );
  } else {
    for (const msg of chatMessages) {
      const cls = `msg-row ${msg.role}${msg.error ? " error" : ""}`;
      const row = el("div", { class: cls });
      if (msg.role === "assistant" && msg.tools?.length) {
        row.append(renderToolTrace(msg.tools));
      }
      if (msg.loading && !msg.text) {
        row.append(
          el(
            "div",
            { class: "typing-indicator", "aria-label": "Genie is thinking" },
            el("span", { class: "typing-dot" }),
            el("span", { class: "typing-dot" }),
            el("span", { class: "typing-dot" })
          )
        );
      } else {
        row.append(el("div", { class: "msg-bubble" }, msg.text));
      }
      if (msg.role === "assistant" && msg.tools?.length) {
        const recs = extractDishRecs(msg.tools);
        if (recs.length) row.append(renderRecCards(recs));
      }
      if (msg.error && msg.retryPrompt) {
        row.append(
          el(
            "button",
            {
              type: "button",
              class: "btn btn-secondary btn-sm",
              disabled: chatBusy,
              onclick: () => sendChatMessage(msg.retryPrompt),
            },
            "Retry"
          )
        );
      }
      msgList.append(row);
    }
  }

  const input = el("input", {
    id: "chat-input",
    class: "input",
    type: "text",
    placeholder: chatBusy ? "Genie is working through tools…" : "Ask for spicy veg under ₹300, or reply yes to confirm…",
    disabled: chatBusy,
    autocomplete: "off",
  });

  const sendBtn = el(
    "button",
    { type: "submit", class: "btn btn-primary", disabled: chatBusy },
    chatBusy ? "Thinking…" : "Send"
  );

  const composer = el(
    "form",
    {
      class: "chat-composer",
      onsubmit: (e) => {
        e.preventDefault();
        const val = input.value;
        input.value = "";
        sendChatMessage(val);
      },
    },
    el("div", { class: "chat-input-row" }, input, sendBtn),
    el(
      "div",
      { class: "subtle", style: "font-size:0.7rem;display:flex;justify-content:space-between;gap:8px;flex-wrap:wrap" },
      el("span", {}, "All tool calls go through Twiggy MCP guardrails."),
      chatBusy && pendingStreamController
        ? el(
            "button",
            {
              type: "button",
              class: "btn btn-ghost btn-sm",
              style: "padding:2px 8px",
              onclick: () => pendingStreamController && pendingStreamController.abort(),
            },
            "Stop"
          )
        : null
    )
  );

  const panel = el(
    "section",
    { class: "chat-panel" },
    el(
      "div",
      { class: "chat-header" },
      el(
        "div",
        { class: "chat-identity" },
        el("div", { class: "genie-avatar", "aria-hidden": "true" }, "G"),
        el("div", {}, el("h2", {}, "Genie AI"), el("p", {}, `Live MCP assistant · ${user.city}`))
      ),
      el(
        "button",
        {
          type: "button",
          class: "btn btn-ghost btn-sm",
          disabled: !chatMessages.length || chatBusy,
          onclick: () => setState({ chatMessages: [] }),
        },
        "Clear view"
      )
    ),
    msgList,
    composer
  );

  const sidebar = el(
    "aside",
    { class: "chat-sidebar" },
    el(
      "div",
      { class: "side-card" },
      el("h3", {}, "Suggested prompts"),
      ...PROMPT_SUGGESTIONS.map((p) =>
        el("button", { type: "button", class: "prompt-btn", disabled: chatBusy, onclick: () => sendChatMessage(p) }, p)
      )
    ),
    el(
      "div",
      { class: "side-card" },
      el("h3", {}, "Your safety profile"),
      el(
        "div",
        { style: "display:flex;flex-wrap:wrap;gap:6px" },
        el("span", { class: "badge badge-accent" }, user.city),
        el("span", { class: "badge badge-success" }, user.diet),
        el("span", { class: "badge badge-neutral" }, formatINR(user.budget))
      ),
      el(
        "p",
        { class: "muted", style: "font-size:0.78rem" },
        user.allergens?.length ? `Strictly blocking: ${user.allergens.join(", ")}` : "No allergies configured."
      ),
      el(
        "button",
        {
          type: "button",
          class: "btn btn-secondary btn-sm btn-block",
          onclick: () => setState({ cartOpen: true }),
        },
        `Open cart (${formatINR(state.cart?.total || 0)})`
      )
    )
  );

  container.append(el("div", { class: "view chat-layout" }, panel, sidebar));
  scrollChatBottom();
}

export { lastPromptText };
