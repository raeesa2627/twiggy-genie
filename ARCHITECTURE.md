# Architecture
```mermaid
flowchart LR
  B[Browser] -->|"Cookie + CSRF (/api/session/*, /api/*, /chat)"| G[Genie agent]
  G -->|tool calling| L[Gemini]
  G -->|MCP + bearer token| M[MCP server /mcp]
  X[Claude / Cursor / Inspector] -->|Bearer token| M
  M --> C[core.py: commerce and guardrails] --> S[(SQLite)]
  C --> J[dataset JSON]
```
Genie and the MCP server run in one process (`genie.py` + `server.py`).

## Data model
SQLite key-value table `kv(k, v)`:
- `account:<email>` (PBKDF2-SHA256 salt/hash, `uid`)
- `user:<id>` (diet, allergens, city, budget, lat/lng, cart, address, email)
- `token:<sha256>` -> `uid`, `csrf:<sha256>` -> CSRF secret, `token_exp:<sha256>` -> expiry timestamp (24h for browser sessions)
- `confirm:<id>` (user, cart snapshot, total, 5-minute expiry, state)
- `order:<id>` (user, total, placed timestamp, cancelled flag, items snapshot, restaurant, address)

## Security & Trade-offs
- **Rules live in `core.py`**: No prompt or client can skip allergen, diet (`veg`, `jain`, `eggetarian`, `nonveg`), city, closed-restaurant, or confirmation checks.
- **Browser vs MCP Auth**: Browser sessions use cookie-only endpoints (`/api/session/login`, `/api/session/signup`, `/api/me`, `/api/logout`) with `HttpOnly`, `SameSite=Lax`, `Secure` (HTTPS / `COOKIE_SECURE=1` / opt-in `TRUST_PROXY_HEADERS=1`), server-verified `X-CSRF-Token`, and scheme+host `Origin` validation; raw bearer tokens are never returned to browser JS or stored in `localStorage`/`sessionStorage`. External MCP/eval clients continue using `Authorization: Bearer <token>`.
- **Confirmation protocol**: Single-use, 5-minute `confirmation_id`s bound to user and exact cart. `confirm_order` is required before `place_order`, plus `confirm_large_order` for totals over ₹2,000. Placement consumes the confirmation and creates the order in one `begin immediate` SQLite transaction. `genie.py` strips confirmation/placement tools from Gemini's tool list and handles `"yes"` statefully.
- **Prompt injection defense**: Restaurant `description` is never returned by MCP tools or REST discovery/menu/search endpoints.
- **Concurrency & Sessions**: Cart mutations, previews, and order placement share `DB_LOCK` (`threading.RLock()`) and SQLite transactions. Chat turns serialize per authenticated user (`SESSION_TTL = 1800`, `HISTORY_LIMIT = 24`, in memory).
- **ETA**: Assumes city-center baseline at 20 km/h + dish `prep_minutes`.
