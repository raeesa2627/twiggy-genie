# Architecture
```mermaid
flowchart LR
  B[Browser] -->|"Cookie + CSRF (/api/session/*, /api/*, /chat)"| G[Genie agent]
  G -->|tool calling, token streaming| L[Gemini]
  B -->|"SSE /api/orders/{id}/events"| G
  G -->|MCP + bearer token| M[MCP server /mcp]
  X[Claude / Cursor / Inspector] -->|Bearer token| M
  M --> C[core.py: commerce and guardrails] --> S[(SQLite)]
  C --> J[dataset JSON]
```
Genie and the MCP server run in one process (`genie.py` + `server.py`). `genie.build_app()` wraps the MCP app with a small ASGI middleware that answers HTTP 401 on `/mcp` without a valid bearer token.

## Data model
SQLite key-value table `kv(k, v)`:
- `account:<email>` (PBKDF2-SHA256 salt/hash, `uid`, failed-login counter, `locked_until`)
- `user:<id>` (diet, allergens, city, budget, lat/lng delivery point, `located`, cart, address, email)
- `token:<sha256>` -> `uid`, `csrf:<sha256>` -> CSRF secret, `token_exp:<sha256>` -> expiry timestamp (24h for browser sessions)
- `confirm:<id>` (user, cart snapshot, total, 5-minute expiry, state)
- `order:<id>` (user, total, placed timestamp, cancelled flag, items snapshot, restaurant, address)

## Security & Trade-offs
- **Rules live in `core.py`**: No prompt or client can skip allergen, diet (`veg`, `jain`, `eggetarian`, `nonveg`), city, closed-restaurant, or confirmation checks.
- **Browser vs MCP Auth**: Browser sessions use cookie-only endpoints (`/api/session/login`, `/api/session/signup`, `/api/me`, `/api/logout`) with `HttpOnly`, `SameSite=Lax`, `Secure` (HTTPS / `COOKIE_SECURE=1` / opt-in `TRUST_PROXY_HEADERS=1`), server-verified `X-CSRF-Token`, and scheme+host `Origin` validation; raw bearer tokens are never returned to browser JS or stored in `localStorage`/`sessionStorage`. External MCP/eval clients continue using `Authorization: Bearer <token>`.
- **Confirmation protocol**: `preview_order` returns a single-use, 5-minute `confirmation_id` bound to the user and the exact cart; `place_order` needs it (contract). Totals over ₹2,000 also need `confirm_large_order` (the user is asked twice). `confirm_order` is an optional first step used by the web checkout. Placement consumes the confirmation and creates the order in one `begin immediate` SQLite transaction. `genie.py` strips confirmation/placement tools from Gemini's tool list and handles "yes" (also "haan", "go ahead") in code; the cart preview shown to the user is generated in code from `preview_order`, so it always matches what "yes" places.
- **Prompt injection defense**: Restaurant `description` is never returned by MCP tools or REST discovery/menu/search endpoints.
- **Explaining refusals**: search only returns safe dishes, so `explain_unavailable` (core `explain`) reports why a named item is not offered (allergen, diet, closed, other city, price, not on Twiggy) without exposing unsafe items as orderable.
- **Concurrency & Sessions**: Cart mutations, previews, and order placement share `DB_LOCK` (`threading.RLock()`) and SQLite transactions. Chat turns serialize per authenticated user (`SESSION_TTL = 1800`, `HISTORY_LIMIT = 24`, in memory). History is trimmed only at a user text turn (`trim_history`), so a `functionCall` is never separated from its `functionResponse`.
- **Per-turn context**: each turn's system prompt includes the profile from the server (diet, allergens, budget) and the usual order, so the model doesn't confuse a price limit in a message with the budget.
- **ETA**: `prep_minutes` + straight-line distance at 20 km/h from the user's delivery point. The point is set with "Use my current location" on the Profile page (or `lat`/`lng` on sign-up / eval token, validated to be inside the city); otherwise it is the city centre.
- **Live tracking (G3)**: `/api/orders/{id}/events` is a server-sent-events stream (cookie auth) that pushes each status change; the chat subscribes after `place_order`.
- **Streaming (G1)**: `llm_stream` uses `streamGenerateContent?alt=sse`, yields text deltas to the chat as `{"delta": ...}` NDJSON events, keeps function calls and thought signatures intact, and falls back to `generateContent` if streaming fails before any text.
