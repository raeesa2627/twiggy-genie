/* Genie AI conversational assistant (NDJSON streaming over cookie-auth /chat).
 * - token streaming ("delta" events) with a readable tool-call trace
 * - cart preview card with an explicit "Yes, place it" button (the server still checks the confirmation id)
 * - live cart panel next to the chat
 * - live order status pushed into the chat over SSE (/api/orders/{id}/events)
 * - "your usual" suggestion from past orders
 * - voice: speech in (SpeechRecognition, en-IN) and replies read aloud (speechSynthesis)
 */
import { api } from "./api.js";
import { getState, setState } from "./state.js";
import { $, el, clear, formatINR, spiceLabel, setButtonLoading } from "./utils.js";
import { addDishToCart } from "./cart.js";

const PROMPT_SUGGESTIONS = [
  "Find spicy vegetarian food under ₹300.",
  "Order dinner without peanuts.",
  "Find food delivered within 30 minutes.",
  "Do plate paneer butter masala, kam teekha.",
];

const STATUS_COPY = {
  PLACED: "Order placed",
  ACCEPTED: "Accepted by the kitchen",
  PREPARING: "Being prepared",
  OUT_FOR_DELIVERY: "Out for delivery",
  DELIVERED: "Delivered. Enjoy your meal!",
  CANCELLED: "Cancelled",
};

let pendingStreamController = null;
let lastPromptText = "";
let msgSeq = 0;
const orderStreams = new Map();
let usualRequested = false;

const SpeechRec = window.SpeechRecognition || window.webkitSpeechRecognition;
let recognition = null;
let listening = false;

let speakOn = false; // in memory only (this app never uses browser storage)

function speakEnabled() {
  return speakOn;
}

function setSpeak(on) {
  speakOn = on;
  if (!on && window.speechSynthesis) window.speechSynthesis.cancel();
  setState({ speakTick: Date.now() });
}

function speak(text) {
  if (!speakEnabled() || !window.speechSynthesis || !text) return;
  const u = new SpeechSynthesisUtterance(text.replace(/₹/g, "rupees "));
  u.lang = "en-IN";
  window.speechSynthesis.speak(u);
}

function extractDishRecs(tools) {
  const seen = new Set();
  const out = [];
  for (const t of tools || []) {
    if (!["search_restaurants", "get_menu"].includes(t.tool)) continue;
    const raw = t.result?.result || t.result;
    const arr = Array.isArray(raw) ? raw : [];
    for (const d of arr) {
      if (!d || !d.dish_id || seen.has(d.dish_id) || d.delivers_to_you === false) continue;
      seen.add(d.dish_id);
      out.push(d);
      if (out.length >= 6) return out;
    }
  }
  return out;
}

function appendMessage(msg) {
  const id = ++msgSeq;
  setState((s) => ({ chatMessages: [...s.chatMessages, { id, ...msg }] }));
  return id;
}

function updateMessage(id, updater) {
  setState((s) => {
    const idx = s.chatMessages.findIndex((m) => m.id === id);
    if (idx < 0) return {};
    const list = [...s.chatMessages];
    list[idx] = updater(list[idx]);
    return { chatMessages: list };
  });
}

function watchOrder(orderId) {
  if (!orderId || orderStreams.has(orderId) || !window.EventSource) return;
  const es = new EventSource(`/api/orders/${encodeURIComponent(orderId)}/events`);
  orderStreams.set(orderId, es);
  usualRequested = false; // a new order can change "your usual"
  es.addEventListener("status", (e) => {
    let d;
    try {
      d = JSON.parse(e.data);
    } catch {
      return;
    }
    const text = `Order ${d.order_id}: ${STATUS_COPY[d.status] || d.status}`;
    appendMessage({ role: "assistant", kind: "status", status: d.status, text, ts: Date.now() });
    if (d.status !== "PLACED") speak(text);
    scrollChatBottom();
    if (d.status === "DELIVERED" || d.status === "CANCELLED") {
      es.close();
      orderStreams.delete(orderId);
    }
  });
  es.onerror = () => {
    if (es.readyState === EventSource.CLOSED) orderStreams.delete(orderId);
  };
}

export function stopOrderStreams() {
  for (const es of orderStreams.values()) es.close();
  orderStreams.clear();
  usualRequested = false;
}

export async function sendChatMessage(rawText) {
  const text = (rawText || "").trim();
  if (!text || getState().chatBusy) return;
  lastPromptText = text;

  setState({ chatBusy: true });
  appendMessage({ role: "user", text, ts: Date.now() });
  const mid = appendMessage({ role: "assistant", text: "", draft: "", tools: [], loading: true, error: false, ts: Date.now() });

  pendingStreamController = new AbortController();
  let gotReply = false;
  let spoken = "";

  try {
    await api.streamChat(text, {
      signal: pendingStreamController.signal,
      onEvent: (ev) => {
        if (ev.tool) {
          updateMessage(mid, (m) => ({
            ...m,
            tools: [...(m.tools || []), { tool: ev.tool, args: ev.args || {}, result: ev.result || {} }],
          }));
          if (ev.tool === "place_order" && ev.result && ev.result.order_id) watchOrder(ev.result.order_id);
        }
        if (typeof ev.delta === "string") {
          updateMessage(mid, (m) => ({ ...m, draft: (m.draft || "") + ev.delta, loading: false }));
        }
        if (ev.reply !== undefined && ev.reply !== null) {
          gotReply = true;
          spoken += ` ${ev.reply}`;
          updateMessage(mid, (m) => ({
            ...m,
            text: m.text ? `${m.text}\n${ev.reply}` : String(ev.reply),
            draft: "",
            preview: ev.preview || m.preview,
            loading: false,
          }));
        }
        if (ev.cart && Array.isArray(ev.cart.items)) {
          setState({ cart: ev.cart });
        }
        scrollChatBottom();
      },
    });
    if (!gotReply) {
      updateMessage(mid, (m) => ({
        ...m,
        text: m.text || m.draft || "Done. Let me know if you'd like to adjust anything.",
        draft: "",
        loading: false,
      }));
    }
    speak(spoken.trim());
  } catch (err) {
    if (err.name === "AbortError") {
      updateMessage(mid, (m) => ({ ...m, text: "Request cancelled.", draft: "", loading: false }));
    } else if (err.status !== 401) {
      updateMessage(mid, (m) => ({
        ...m,
        text: err.message || "Genie ran into an issue. Please try again.",
        draft: "",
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
      el("span", { class: hasError ? "badge badge-error" : "badge badge-success" }, hasError ? "Refused" : "Verified")
    ),
    el(
      "div",
      { class: "tool-trace-body" },
      ...tools.map((t) =>
        el(
          "div",
          { style: "margin-bottom:8px" },
          el("strong", {}, `${t.tool}`),
          ` ${JSON.stringify(t.args)}\n→ ${t.result?.error ? `REFUSED: ${t.result.error}` : "OK"}`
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

function renderPreviewCard(preview, isLatest, busy) {
  return el(
    "div",
    { class: "preview-card", "data-testid": "chat-preview" },
    el("div", { class: "preview-card-title" }, `Cart preview · ${preview.items[0]?.restaurant || ""}`),
    ...preview.items.map((i) =>
      el("div", { class: "preview-line" }, el("span", {}, `${i.qty} × ${i.name}`), el("span", {}, formatINR(i.price * i.qty)))
    ),
    el("div", { class: "preview-line preview-total" }, el("span", {}, "Total"), el("strong", {}, formatINR(preview.total))),
    preview.over_budget ? el("div", { class: "preview-note" }, "Above your per-order budget.") : null,
    preview.large_order ? el("div", { class: "preview-note" }, "Above ₹2,000: you will be asked twice.") : null,
    isLatest
      ? el(
          "div",
          { class: "preview-actions" },
          el("button", { type: "button", class: "btn btn-primary btn-sm", disabled: busy, onclick: () => sendChatMessage("yes") }, "Yes, place it"),
          el(
            "button",
            { type: "button", class: "btn btn-ghost btn-sm", disabled: busy, onclick: () => $("chat-input")?.focus() },
            "Change something"
          )
        )
      : null
  );
}

function renderCartPanel(state) {
  const cart = state.cart || { items: [], total: 0 };
  const items = cart.items || [];
  return el(
    "div",
    { class: "side-card", "data-testid": "chat-cart-panel" },
    el("h3", {}, "Your cart"),
    items.length
      ? el(
          "div",
          { class: "side-cart-lines" },
          el("div", { class: "muted", style: "font-size:0.75rem" }, items[0].restaurant),
          ...items.map((i) =>
            el("div", { class: "preview-line" }, el("span", {}, `${i.qty} × ${i.name}`), el("span", {}, formatINR(i.price * i.qty)))
          ),
          el("div", { class: "preview-line preview-total" }, el("span", {}, "Total"), el("strong", {}, formatINR(cart.total))),
          cart.total > (state.user?.budget || Infinity)
            ? el("div", { class: "preview-note" }, `Above your ${formatINR(state.user.budget)} budget`)
            : null
        )
      : el("p", { class: "muted", style: "font-size:0.8rem" }, "Empty. Ask Genie for something, or add dishes from Discover."),
    el(
      "button",
      { type: "button", class: "btn btn-secondary btn-sm btn-block", disabled: !items.length, onclick: () => setState({ cartOpen: true }) },
      "Open cart"
    )
  );
}

function loadUsual() {
  if (usualRequested) return;
  usualRequested = true;
  api
    .usual()
    .then((r) => setState({ usual: r?.usual || null }))
    .catch(() => setState({ usual: null }));
}

function startListening(input) {
  if (!SpeechRec || getState().chatBusy) return;
  if (listening && recognition) {
    recognition.stop();
    return;
  }
  recognition = new SpeechRec();
  recognition.lang = "en-IN";
  recognition.interimResults = true;
  let finalText = "";
  recognition.onresult = (e) => {
    let interim = "";
    for (let i = e.resultIndex; i < e.results.length; i++) {
      if (e.results[i].isFinal) finalText += e.results[i][0].transcript;
      else interim += e.results[i][0].transcript;
    }
    const box = $("chat-input");
    if (box) box.value = (finalText + interim).trim();
  };
  recognition.onend = () => {
    listening = false;
    setState({ speakTick: Date.now() });
    if (finalText.trim()) sendChatMessage(finalText.trim());
  };
  recognition.onerror = () => {
    listening = false;
    setState({ speakTick: Date.now() });
  };
  listening = true;
  recognition.start();
  setState({ speakTick: Date.now() });
}

export function renderChatView(container, state) {
  clear(container);
  const { user, chatMessages, chatBusy } = state;
  loadUsual();

  const msgList = el("div", { id: "chat-messages", class: "chat-messages", role: "log", "aria-live": "polite" });
  const lastPreviewId = [...chatMessages].reverse().find((m) => m.preview)?.id;
  const placedAfterPreview = chatMessages.some(
    (m) => m.id > (lastPreviewId || 0) && (m.tools || []).some((t) => t.tool === "place_order" && t.result?.order_id)
  );

  if (!chatMessages.length) {
    const usual = state.usual;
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
        usual
          ? el(
              "button",
              { type: "button", class: "prompt-btn usual-btn", "data-testid": "usual-order", onclick: () => sendChatMessage("my usual please") },
              `Your usual from ${usual.restaurant}: ${usual.items.map((i) => `${i.usual_qty} × ${i.name}`).join(", ")}?`
            )
          : null,
        el(
          "div",
          { class: "chip-group", style: "justify-content:center" },
          ...PROMPT_SUGGESTIONS.map((p) => el("button", { type: "button", class: "prompt-btn", onclick: () => sendChatMessage(p) }, p))
        )
      )
    );
  } else {
    for (const msg of chatMessages) {
      if (msg.kind === "status") {
        msgList.append(
          el("div", { class: "msg-row assistant" }, el("div", { class: `order-status-pill status-${msg.status}`, "data-testid": "order-status" }, msg.text))
        );
        continue;
      }
      const cls = `msg-row ${msg.role}${msg.error ? " error" : ""}`;
      const row = el("div", { class: cls });
      if (msg.role === "assistant" && msg.tools?.length) {
        row.append(renderToolTrace(msg.tools));
      }
      const shown = [msg.text, msg.draft].filter(Boolean).join("\n");
      if (msg.loading && !shown) {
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
        row.append(el("div", { class: `msg-bubble${msg.draft ? " streaming" : ""}` }, shown));
      }
      if (msg.preview && msg.preview.items?.length) {
        row.append(renderPreviewCard(msg.preview, msg.id === lastPreviewId && !placedAfterPreview, chatBusy));
      }
      if (msg.role === "assistant" && msg.tools?.length) {
        const recs = extractDishRecs(msg.tools);
        if (recs.length && !msg.preview) row.append(renderRecCards(recs));
      }
      if (msg.error && msg.retryPrompt) {
        row.append(
          el(
            "button",
            { type: "button", class: "btn btn-secondary btn-sm", disabled: chatBusy, onclick: () => sendChatMessage(msg.retryPrompt) },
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
    placeholder: chatBusy ? "Genie is working through tools…" : listening ? "Listening…" : "Ask for spicy veg under ₹300, or reply yes to confirm…",
    disabled: chatBusy,
    autocomplete: "off",
    "aria-label": "Message Genie",
  });

  const micBtn = SpeechRec
    ? el(
        "button",
        {
          type: "button",
          class: `btn btn-secondary mic-btn${listening ? " listening" : ""}`,
          disabled: chatBusy,
          title: "Speak your order (English or Hinglish)",
          "aria-label": listening ? "Stop listening" : "Speak your order",
          "aria-pressed": String(listening),
          onclick: () => startListening(input),
        },
        listening ? "■" : "🎤"
      )
    : null;

  const sendBtn = el("button", { type: "submit", class: "btn btn-primary", disabled: chatBusy }, chatBusy ? "Thinking…" : "Send");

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
    el("div", { class: "chat-input-row" }, input, micBtn, sendBtn),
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

  const voiceOn = speakEnabled();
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
        "div",
        { style: "display:flex;gap:4px" },
        window.speechSynthesis
          ? el(
              "button",
              {
                type: "button",
                class: "btn btn-ghost btn-sm",
                "aria-pressed": String(voiceOn),
                title: "Read Genie's replies aloud",
                onclick: () => setSpeak(!voiceOn),
              },
              voiceOn ? "🔊 Voice on" : "🔈 Voice off"
            )
          : null,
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
      )
    ),
    msgList,
    composer
  );

  const sidebar = el(
    "aside",
    { class: "chat-sidebar" },
    renderCartPanel(state),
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
      el("button", { type: "button", class: "btn btn-ghost btn-sm btn-block", onclick: () => setState({ view: "profile" }) }, "Edit profile")
    ),
    el(
      "div",
      { class: "side-card" },
      el("h3", {}, "Suggested prompts"),
      ...PROMPT_SUGGESTIONS.map((p) =>
        el("button", { type: "button", class: "prompt-btn", disabled: chatBusy, onclick: () => sendChatMessage(p) }, p)
      )
    )
  );

  container.append(el("div", { class: "view chat-layout" }, panel, sidebar));
  scrollChatBottom();
}

export { lastPromptText };
