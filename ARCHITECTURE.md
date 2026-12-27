# Twiggy Genie — System Architecture

## 1. Overview

Twiggy Genie is an AI-powered Indian food-ordering platform that allows users to discover restaurants, explore menus, manage carts, preview orders, place orders, and track deliveries through a conversational interface or an external MCP-compatible AI client.

The system consists of three primary components:

1. **Twiggy Commerce Core** — handles restaurant discovery, menus, carts, orders, user profiles, and business rules.
2. **Genie Web Agent** — a Gemini-powered conversational agent that interacts with users and invokes commerce operations.
3. **Remote MCP Server** — exposes the same commerce capabilities to external AI assistants through Streamable HTTP.

Both the web agent and external MCP clients use the same commerce core, ensuring consistent business rules and order validation.

## 2. High-Level Architecture

```mermaid
flowchart TB
    U[User] --> UI[Genie Web Interface]
    UI --> API[Starlette Web API]

    API --> AGENT[Genie Agent]
    AGENT <--> GEMINI[Google Gemini API]
    AGENT --> CORE[Commerce Core]

    EXT[External AI Assistant] --> MCP[MCP Server]
    MCP --> CORE

    CORE --> DB[(SQLite Database)]
    CORE --> DATA[Restaurant and Dish JSON Dataset]

    API --> AUTH[Session and Authentication]
    AUTH --> DB

    CORE --> ORDERS[Order Management]
```

## 3. Main Components

### 3.1 Genie Web Interface

**Technologies:** HTML, CSS, JavaScript

Responsibilities:
- User registration and login.
- Google OAuth authentication.
- User preference and delivery profile management.
- Restaurant and dish discovery.
- Cart management and order preview.
- Conversational food ordering.
- Visible AI tool execution traces.
- Order tracking and cancellation.
- Voice input and spoken responses.

### 3.2 Starlette Web API

**Technology:** Python, Starlette

Responsibilities:
- Serve the frontend and static assets.
- Handle browser authentication and sessions.
- Process REST API requests.
- Manage user profiles and cart operations.
- Handle checkout and order lifecycle operations.
- Provide chat and streaming responses.
- Deliver order updates through Server-Sent Events (SSE).

### 3.3 Genie AI Agent

**Technology:** Google Gemini API

The Genie agent processes natural-language food requests and decides which commerce tools to invoke.

Example:

User request:

"Find spicy vegetarian food under ₹300 in Bengaluru."

Agent workflow:

1. Interpret the user's request.
2. Identify relevant search constraints.
3. Invoke restaurant or dish discovery tools.
4. Present suitable options.
5. Add selected dishes to the cart.
6. Preview the order.
7. Ask for explicit confirmation.
8. Place the order only after confirmation.

The agent supports multi-turn conversations, preference-aware suggestions, and Hinglish interactions.

### 3.4 Twiggy Commerce Core

**Technology:** Python

The commerce core contains the application's central business logic.

Responsibilities:
- Restaurant and menu retrieval.
- Dish availability and pricing.
- Dietary and allergen validation.
- City and delivery eligibility.
- Cart operations.
- Order preview generation.
- Confirmation validation.
- Order placement.
- Order tracking and cancellation.

The core is shared by the Genie agent, REST API, and MCP server.

### 3.5 Remote MCP Server

**Technology:** FastMCP, Streamable HTTP

The MCP server exposes commerce functionality to external AI clients through:

`POST/GET https://twiggy-genie-bgf5.onrender.com/mcp`

The server supports bearer-token authentication and exposes the following tools:

| Tool | Responsibility |
|---|---|
| `search_restaurants` | Search restaurants and suitable dishes |
| `get_menu` | Retrieve a restaurant's menu |
| `add_to_cart` | Add, update, or remove cart items |
| `view_cart` | Retrieve the current cart |
| `preview_order` | Generate an order preview and confirmation ID |
| `confirm_order` | Record the initial order confirmation |
| `confirm_large_order` | Handle the additional confirmation for large orders |
| `place_order` | Place a validated order |
| `track_order` | Retrieve order status |
| `cancel_order` | Cancel an eligible order |

External MCP-compatible assistants can use the same commerce operations as the Genie web application.

## 4. Authentication Architecture

Twiggy Genie supports separate authentication mechanisms for browser users and external MCP clients.

### Browser Authentication

- Cookie-based sessions.
- HttpOnly session cookies.
- SameSite cookie protection.
- CSRF token validation.
- Origin checks for state-changing requests.
- Google OAuth authentication.
- Server-side session expiration and logout revocation.

### MCP Authentication

- Bearer-token authentication.
- User-specific access to commerce operations.
- Invalid or missing tokens are rejected with HTTP 401.
- User-specific cart and order data are isolated.

## 5. Order Processing Workflow

```mermaid
flowchart TD
    A[User Requests Food] --> B[Search Restaurants]
    B --> C[Select Dishes]
    C --> D[Add Items to Cart]
    D --> E[Preview Order]
    E --> F[Generate Confirmation ID]
    F --> G{User Confirms?}

    G -->|No| H[Modify or Cancel]
    H --> D

    G -->|Yes| I{Total Above ₹2,000?}

    I -->|Yes| J[Request Second Confirmation]
    J --> K{Second Yes?}
    K -->|No| H
    K -->|Yes| L[Place Order]

    I -->|No| L
    L --> M[Track Order]
```

### Order Security

The order confirmation mechanism is enforced in backend code rather than relying solely on the AI model.

- Confirmation IDs are single-use.
- Confirmation IDs expire after five minutes.
- They are bound to the authenticated user and exact cart.
- Cart changes invalidate the previous preview.
- Orders cannot be placed without valid confirmation.
- Orders above ₹2,000 require an additional confirmation.

## 6. Data Architecture

**Database:** SQLite
**Catalog:** JSON datasets

The database stores application state such as:
- User profiles and account information.
- Authentication and session records.
- Shopping carts.
- Order records.
- Confirmation records.
- Application key-value data.

Restaurant and dish catalog information is maintained in JSON datasets.

The commerce core applies validation before accepting cart or order operations.

## 7. Security and Business Guardrails

The application enforces important restrictions server-side:

| Guardrail | Enforcement |
|---|---|
| Dietary preferences | Validate dish eligibility |
| Allergens | Reject dishes matching recorded allergens |
| City restrictions | Validate restaurant and delivery city |
| Restaurant availability | Reject unavailable restaurants |
| Budget | Apply budget-aware discovery and order checks |
| Order confirmation | Require valid confirmation IDs |
| Large orders | Require a second confirmation above ₹2,000 |
| User isolation | Prevent cross-user cart and order access |
| Prompt injection | Keep untrusted restaurant text out of model instructions |

Allergen filtering depends on the accuracy and completeness of the catalog metadata.

## 8. Technology Stack

| Layer | Technology |
|---|---|
| Frontend | HTML, CSS, JavaScript |
| Backend | Python, Starlette |
| AI Model | Google Gemini API |
| Agent Tool Calling | Gemini Function/Tool Calling |
| MCP Framework | FastMCP |
| MCP Transport | Streamable HTTP |
| Database | SQLite |
| Catalog | JSON |
| Browser Authentication | Session cookies, Google OAuth |
| External Authentication | Bearer tokens |
| Streaming | Server-Sent Events |
| Testing | Python unittest, MCP Inspector |
| Hosting | Render |

## 9. Deployment Architecture

The application is deployed on Render.

**Production application:**

https://twiggy-genie-bgf5.onrender.com

**Remote MCP endpoint:**

https://twiggy-genie-bgf5.onrender.com/mcp

The backend serves the web interface, REST endpoints, conversational agent, and MCP transport.

Production environment variables include:
- `GEMINI_API_KEY`
- `GOOGLE_CLIENT_ID`
- `GOOGLE_CLIENT_SECRET`
- `GOOGLE_REDIRECT_URI`
- `COOKIE_SECURE`
- `TRUST_PROXY_HEADERS`

Secrets must be configured through the deployment environment and must never be committed to Git.

## 10. Testing and Evaluation

The project includes tests for:
- Commerce and business-rule validation.
- Authentication and authorization.
- Cross-user data isolation.
- MCP authentication and tool behavior.
- Order confirmation and replay protection.
- REST API behavior.
- Agent conversation evaluation.

The evaluation suite measures task success, constraint violations, tool calls, latency, token usage, and estimated model cost.

## 11. Current Limitations and Future Improvements

### Current Limitations
- SQLite is used instead of PostgreSQL.
- Order status is simulated; there is no real restaurant POS integration.
- Catalog availability and allergen accuracy depend on the supplied dataset.
- Group ordering is not implemented.

### Future Improvements
- Migrate persistent storage to PostgreSQL.
- Integrate real restaurant ordering and delivery systems.
- Improve catalog coverage and allergen metadata.
- Add group ordering and shared carts.
- Expand automated evaluation and production monitoring.

---

**Architecture principle:** The Genie web agent and external MCP assistants must use the same commerce core and server-side business rules. This keeps ordering behavior consistent regardless of which AI interface the customer uses.
## 17. Implementation Details: Data Model and Security

### Data model

SQLite uses a key-value table `kv(k, v)`:

- `account:<email>` — PBKDF2-SHA256 salt/hash, `uid`, failed-login counter, and `locked_until`.
- `user:<id>` — diet, allergens, city, budget, latitude/longitude delivery point, `located`, cart, address, and email.
- `token:<sha256>` — user ID; `csrf:<sha256>` — CSRF secret; `token_exp:<sha256>` — expiry timestamp (24 hours for browser sessions).
- `confirm:<id>` — user, cart snapshot, total, 5-minute expiry, and state.
- `order:<id>` — user, total, placed timestamp, cancelled flag, items snapshot, restaurant, and address.

### Security and trade-offs

- **Core guardrails:** Rules in `core.py` enforce allergen, diet (`veg`, `jain`, `eggetarian`, `nonveg`), city, closed-restaurant, and confirmation checks.
- **Browser and MCP authentication:** Browser sessions use cookie-only endpoints with `HttpOnly`, `SameSite=Lax`, `Secure`, server-verified CSRF tokens, and Origin validation. Raw bearer tokens are never returned to browser JavaScript or stored in browser storage. External MCP/evaluation clients use bearer-token authorization.
- **Order confirmation:** `preview_order` returns a single-use, five-minute confirmation ID bound to the user and exact cart. `place_order` requires it. Totals above ₹2,000 also require `confirm_large_order`. Web checkout uses `confirm_order` as an optional first step. Placement consumes the confirmation and creates the order in one `BEGIN IMMEDIATE` SQLite transaction. The Genie code handles explicit approval such as "yes", "haan", or "go ahead".
- **Prompt-injection defense:** Restaurant descriptions are not returned by MCP tools or REST discovery, menu, and search endpoints.
- **Explaining unavailable items:** `explain_unavailable` reports why an item is unavailable, such as allergen, diet, closed restaurant, another city, price, or not being listed on Twiggy.
- **Concurrency and sessions:** Cart mutations, previews, and order placement share `DB_LOCK` (`threading.RLock()`) and SQLite transactions. Chat turns serialize per authenticated user. Sessions use `SESSION_TTL = 1800` and `HISTORY_LIMIT = 24`. History trimming occurs only at a user text turn so a `functionCall` is not separated from its `functionResponse`.
- **Per-turn context:** Each turn's system prompt includes the server-side profile (diet, allergens, budget) and usual order.
- **ETA calculation:** ETA uses preparation time plus straight-line travel distance at 20 km/h from the delivery point. If no delivery point is available, the city centre is used.
- **Live tracking (G3):** `/api/orders/{id}/events` is a cookie-authenticated server-sent-events stream that pushes status changes. The chat subscribes after `place_order`.
- **Streaming (G1):** `llm_stream` uses `streamGenerateContent?alt=sse`, yields text deltas as NDJSON events, preserves function calls and thought signatures, and falls back to `generateContent` if streaming fails before any text.
