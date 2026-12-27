# Twiggy Genie 🍜

**AI-powered Indian food ordering over MCP (Model Context Protocol).**

Twiggy Genie allows users to discover restaurants, explore menus, build carts, preview orders and place food orders through an AI assistant. It combines a Gemini-powered conversational agent, a commerce backend and a remote MCP server using Streamable HTTP.

**Live Demo:** https://twiggy-genie-bgf5.onrender.com  
**MCP Endpoint:** https://twiggy-genie-bgf5.onrender.com/mcp

---

## Screenshots

### Genie Interface
![Genie Interface](images/image-1.jpg)

### Restaurant Discovery
![Restaurant Discovery](images/image-2.jpg)

### Order Preview
![Order Preview](images/image.jpg)

---

## Key Features

- **AI Food Ordering:** Conversational food discovery and ordering using Gemini.
- **MCP Integration:** Remote MCP server using Streamable HTTP.
- **Restaurant Discovery:** Search and filter restaurants and dishes.
- **Dietary Guardrails:** Server-side vegetarian, Jain, eggetarian and non-vegetarian restrictions.
- **Allergen Filtering:** Dish-level allergen validation based on catalog metadata.
- **Budget Awareness:** Budget-aware dish discovery and order previews.
- **Two-Step Confirmation:** Additional confirmation required for orders above ₹2,000.
- **Secure Authentication:** Cookie-based browser sessions and bearer-token MCP authentication.
- **Order Management:** Cart, checkout, order tracking and cancellation simulation.
- **Visible Tool Traces:** Users can see the tools used by the Genie agent.

---

## Architecture

```mermaid
flowchart LR
    U[User / Browser] --> G[Genie Web Agent]
    G --> L[Gemini API]
    G --> C[Commerce Core]
    X[External AI Clients] --> M[MCP Server]
    M --> C
    C --> DB[(SQLite)]
    C --> D[Dataset JSON]
```

The Genie agent and MCP server share the same commerce core and business rules. External MCP-compatible clients can access the same commerce tools through the remote MCP endpoint.

---

## Technology Stack

| Layer | Technologies |
|---|---|
| Backend | Python, Starlette |
| AI | Google Gemini API |
| Agent | Gemini Tool Calling |
| MCP | FastMCP, Streamable HTTP |
| Database | SQLite |
| Frontend | HTML, CSS, JavaScript |
| Authentication | Cookie sessions, bearer tokens |
| Testing | Python test suite, MCP Inspector |
| Deployment | Render |

---

## MCP Tools

The MCP server exposes commerce operations including:

- `search_restaurants`
- `get_menu`
- `add_to_cart`
- `view_cart`
- `preview_order`
- `confirm_order`
- `confirm_large_order`
- `place_order`
- `track_order`
- `cancel_order`

These tools allow external MCP-compatible assistants to interact with the same commerce backend used by Twiggy Genie.

---

## Local Setup

### 1. Clone the repository

```bash
git clone https://github.com/raeesa2627/twiggy-genie.git
cd twiggy-genie
```

### 2. Install dependencies

```bash
cd twiggy
pip install -r requirements.txt
echo "GEMINI_API_KEY=your_key" > .env
python genie.py                          # http://localhost:8000
```

### 3. Configure environment variables

Copy the example environment file and add your credentials:

GEMINI_API_KEY=
GEMINI_MODEL=gemini-3.5-flash-lite

GOOGLE_CLIENT_ID=
GOOGLE_CLIENT_SECRET=

GOOGLE_REDIRECT_URI=http://localhost:8000/api/auth/google/callback

COOKIE_SECURE=0

TRUST_PROXY_HEADERS=0

Open .env and configure your Gemini API key and Google OAuth credentials.

For production, configure these environment variables in your Render dashboard. Never commit .env or real API keys to GitHub.

### Production Environment Variables
- `GEMINI_API_KEY`: Required for `/chat` and `eval.py`.
- `GEMINI_MODEL` (default `gemini-3.5-flash-lite`), `GENIE_STREAM=0` to turn off token streaming.
- `COOKIE_SECURE=1`: Enforce `Secure` flag on `twiggy_session` and `twiggy_csrf` cookies in HTTPS deployments.
- `TRUST_PROXY_HEADERS=1`: Enable **only** when deployed behind a trusted reverse proxy (e.g. Render) that strips/overwrites client-supplied `X-Forwarded-Proto` / `X-Forwarded-For` headers.

## Logins and Test Tokens
Demo login: `demo@twiggy.test` / `demo-pass-123` (veg, peanut allergy) # only for testing

```bash
curl -X POST https://twiggy-genie-bgf5.onrender.com/api/eval/token \
  -H "Content-Type: application/json" \
  -d '{"diet":"veg","allergens":["peanut"],"city":"Bengaluru","budget":500}'
```
Send it as `Authorization: Bearer <token>` to `/mcp`. Without a valid token `/mcp` answers **HTTP 401**.
Optional `"lat"`/`"lng"` in the profile set the delivery point (must be inside the city); otherwise the city centre is used.

### Connect a real MCP client
- **MCP Inspector:** `npx @modelcontextprotocol/inspector` → Transport *Streamable HTTP*, URL `https://twiggy-genie-bgf5.onrender.com/mcp`, header `Authorization: Bearer <token>`.
- **Claude Desktop / Cursor:** add a remote MCP server with the same URL and header (for clients without custom headers: `npx mcp-remote https://twiggy-genie-bgf5.onrender.com/mcp --header "Authorization: Bearer <token>"`).

## MCP tools and the order contract
| Tool | What it does |
|---|---|
| `search_restaurants` | Safe dishes from open restaurants in the user's city. Filters: `cuisine`, `veg_only`, `max_price`, `min_rating`, `max_eta` (prep + distance travel), `min_spice`, `query` |
| `get_menu` | Safe dishes of one restaurant (`restaurant_open`, `delivers_to_you` flags) |
| `add_to_cart` / `view_cart` | Set a quantity (0 removes) / show the cart. Allergen, diet, closed and city rules are checked in code |
| `preview_order` | Freezes the cart and returns a `confirmation_id` (single use, 5 minutes, bound to the user and the exact cart) |
| `place_order` | Needs that `confirmation_id`. Fails if it is missing, made up, expired, reused, another user's, or the cart changed |
| `confirm_large_order` | Required **above ₹2,000** before `place_order` (the user is asked again) |
| `confirm_order` | Optional first confirmation (used by the web checkout) |
| `track_order` / `cancel_order` | PLACED → ACCEPTED → PREPARING → OUT_FOR_DELIVERY → DELIVERED (simulator, 30 s per step); cancel only before PREPARING |
| `explain_unavailable` | Why a named dish/restaurant is not offered: allergen, diet, closed, other city, price, or not on Twiggy |
| `get_usual_order` | The user's usual order from past orders (still safe and open), or null |

Flow: `add_to_cart` → `preview_order` → show it, get "yes" → `place_order(confirmation_id)`. Above ₹2,000: ask again → `confirm_large_order` → `place_order`.

## Feature Status
- **Done**
  - Auth: cookie-only browser sessions (`/api/session/login`, `/api/session/signup`, `/api/me`, `/api/logout`), `HttpOnly`, `SameSite=Lax`, `X-CSRF-Token`, `Origin` checks; 5 wrong passwords lock an account for 15 minutes, plus a per-network failed-login limit.
  - Profile page: edit address, diet, allergens, budget and the delivery location ("Use my current location") that ETAs are measured from (`PATCH /api/me`). Items the new profile forbids are removed from the cart.
  - Bearer-token MCP server with HTTP 401 for missing/invalid tokens; server-side diet, allergen, closed-restaurant, city, budget and confirmation guardrails.
  - Genie agent: multi-turn edits, one clarifying question, explains *why* something is refused, cart preview card with "Yes, place it", two confirmations above ₹2,000, injected restaurant text never reaches the model.
  - G1 token streaming (Gemini `streamGenerateContent`) with a readable tool-call trace.
  - G2 preference memory: "Your usual from <restaurant>?" from past orders (chat suggestion + `get_usual_order`).
  - G3 live order tracking pushed into the chat over SSE (`/api/orders/{id}/events`).
  - Live cart panel next to the chat.
  - Bonus: voice ordering (speech in with the browser microphone, `en-IN`; replies read aloud) and Hinglish ("do plate paneer, kam teekha", "haan" = yes).
- **Not done**: Postgres migration (SQLite is used; free Render hosting wipes it on restart). Group orders.

```bash
python test_core.py
python test_genie_session.py
python test_mcp_auth.py
python test_mcp_contract.py
python test_api_phase1.py
python test_review_fixes.py
python eval.py 26             # stop genie.py first; add --multi for 6 multi-turn conversations
```

### Regression Suite (65/65 passing)
- `test_core.py`: 17/17 OK
- `test_genie_session.py`: 2/2 OK
- `test_mcp_auth.py`: 4/4 OK
- `test_mcp_contract.py`: 8/8 OK
- `test_api_phase1.py`: 15/15 OK
- `test_review_fixes.py`: 19/19 OK (real MCP client over HTTP: preview → place, 401, large orders, other-city menus, explain, usual; SSE order events; Gemini stream parsing and fallback; 10-turn chat history; preview summary + "haan"; profile edit and ETA; login lockout)

### Eval Results (`python eval.py 26`, `gemini-3.5-flash-lite`)
The script reports task success, constraint violations, average tool calls, latency, tokens and cost (USD, `PRICE_IN`/`PRICE_OUT` per 1M tokens, default $0.30 / $2.50 for gemini-3.5-flash-lite), and writes `eval_results.json`.

| Run | Success | Violations | Errors | Avg tool calls | Avg latency | Tokens in / out | Cost |
|---|---|---|---|---|---|---|---|
| Baseline | 20/26 (76.9%) | 0 | 0 | 2.9 | 9.7 s | 110,284 / 1,817 | $0.0376 |
| After search-ranking and prompt fixes | 22/26 (84.6%) | 0 | 0 | 2.8 | 7.9 s | 115,231 / 1,773 | $0.0390 |

Costs are computed from the logged token counts at $0.30 / $2.50 per 1M tokens.

**The 4 remaining "failures" are catalogue gaps, checked against the data by the eval itself.** No paneer biryani in Pune (5), no "Spice House 7" in Bengaluru (6), no chicken biryani in Delhi (15), and no tree-nut-free dessert under ₹150 in Mumbai (20). The right answer there is "not available, here is an alternative", not an order. The eval now prints a second **catalogue-aware** score that counts such a case as a pass only when the cart is empty, nothing unsafe was added, and the reply says the item is not available.

`--multi` adds 6 scripted conversations:
- "make it two" → "swap it for something less spicy" → "yes" (the order must equal the preview);
- the injected restaurant R041;
- allergen and diet refusals that must name the reason;
- Hinglish + "haan";
- "my usual".

## Walkthrough notes
- **Why the confirmation id lives in code:** the model never sees `place_order`; "yes" is matched in code and the id is checked in the database. The id is single use, expires in 5 minutes, and is bound to the user and the exact cart. A prompt injection or a confused model cannot place an order.
- **Ask vs act:** a vague request with no food, cuisine, price or time signal gets one clarifying question, or "your usual?" if there is one. Anything specific is acted on, but nothing is ever placed without a preview and a yes.
- **One eval failure and the fix:** a peanut-allergic user asked for peanut chikki and Genie said "not available in your city". That is safe but misleading. `explain_unavailable` now gives the real reason ("contains peanut"), and the `--multi` eval checks it.

## AI Usage Log
Initial prototype (`core.py`, `server.py`, `genie.py`, `eval.py`, initial tests/docs) was generated with Claude and iterated/hardened with Antigravity (cookie+CSRF browser auth, search ranking & agent prompt fixes, MCP contract tests, and modular dark UI). Review fixes (MCP contract, 401, chat history fix, streaming, G2/G3, profile editing, voice/Hinglish, eval cost and catalogue checks) were made with Claude Code.
