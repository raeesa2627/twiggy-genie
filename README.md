# Twiggy Genie 🍜

**AI-powered Indian food ordering over MCP (Model Context Protocol).**

Twiggy Genie allows users to discover restaurants, explore menus, build carts, preview orders and place food orders through an AI assistant. It combines a Gemini-powered conversational agent, a commerce backend and a remote MCP server using Streamable HTTP.

**Live Demo:** https://twiggy-genie-bgf5.onrender.com  
**MCP Endpoint:** https://twiggy-genie-bgf5.onrender.com/mcp

---

## Screenshots

<!-- Add your screenshots to a screenshots/ folder in the repository. -->

### Genie Interface
![Twiggy Genie Interface](screenshots/genie-interface.png)

### Restaurant Discovery
![Restaurant Discovery](screenshots/restaurant-discovery.png)

### Cart and Order Preview
![Cart and Order Preview](screenshots/order-preview.png)

### MCP Inspector
![MCP Inspector](screenshots/mcp-inspector.png)

### Order Tracking
![Order Tracking](screenshots/order-tracking.png)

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
```

### 3. Configure environment variables

Create a `.env` file:

```env
GEMINI_API_KEY=your_gemini_api_key
```

Refer to `.env.example` for additional configuration.

### 4. Start the application

```bash
python genie.py
```

Open:

```text
http://localhost:8000
```

---

## Production Environment Variables

| Variable | Purpose |
|---|---|
| `GEMINI_API_KEY` | Required for Gemini-powered chat and evaluation |
| `COOKIE_SECURE=1` | Enforces Secure cookies in HTTPS deployments |
| `TRUST_PROXY_HEADERS=1` | Enables trusted reverse-proxy header handling; use only behind a trusted proxy |

---

## Authentication and MCP Access

### Demo Login

```text
Email: demo@twiggy.test
Password: demo-pass-123
```

This is a demo account and should not contain real personal information.

### Generate an External MCP Test Token

```bash
curl -X POST https://twiggy-genie-bgf5.onrender.com/api/eval/token \
  -H "Content-Type: application/json" \
  -d '{"diet":"veg","allergens":["peanut"],"city":"Bengaluru","budget":500}'
```

Use the returned token in MCP Inspector or another MCP-compatible client:

```text
Authorization: Bearer YOUR_TOKEN
```

MCP endpoint:

```text
https://twiggy-genie-bgf5.onrender.com/mcp
```

---

## Testing

Run the regression suite from the `twiggy` directory:

```bash
python test_core.py
python test_genie_session.py
python test_mcp_auth.py
python test_mcp_contract.py
python test_api_phase1.py
```

### Automated Regression Results

| Test Suite | Result |
|---|---:|
| Core | 16/16 |
| Genie Session | 2/2 |
| MCP Authentication | 4/4 |
| MCP Contract | 8/8 |
| API Phase 1 | 15/15 |
| **Total** | **45/45** |

### Agent Evaluation

Run the evaluation after stopping the running Genie server:

```bash
python eval.py 26
```

| Metric | Baseline | Final |
|---|---:|---:|
| Successful intents | 20/26 | 22/26 |
| Success rate | 76.9% | 84.6% |
| Constraint violations | 0 | 0 |
| Errors | 0 | 0 |
| Average tool calls | 2.9 | 2.8 |
| Average latency | 9.7s | 7.9s |

Final evaluation token usage:

- Input tokens: 115,231
- Output tokens: 1,773
- Cost: Unavailable because `PRICE_IN` and `PRICE_OUT` were not configured.

Four evaluation intents remained unsuccessful because the requested dishes were unavailable in the supplied catalog.

---

## Manual MCP Security Verification

The following scenarios were manually tested using MCP Inspector:

| Scenario | Outcome |
|---|---|
| Peanut-allergic user attempts to add a peanut-containing dish | Rejected |
| Vegetarian user attempts to add a non-vegetarian dish | Rejected |
| Order exceeding ₹2,000 | Large-order threshold detected |
| Initial confirmation | Second confirmation required |
| Second confirmation | Accepted |
| Large-order placement | Successfully placed in simulator |

### Large-Order Test Evidence

```json
{
  "order_id": "13a25e8bb08a",
  "status": "PLACED",
  "total": 2448
}
```

The test used nine portions of Schezwan Fried Rice (Regular), totalling ₹2,448.

---

## Security and Guardrails

- Server-side dietary and allergen validation.
- User-bound cart and order ownership.
- Secure browser sessions with CSRF and Origin validation.
- Bearer-token authentication for external MCP clients.
- Single-use confirmation IDs with expiration.
- Additional confirmation for orders exceeding ₹2,000.
- Restaurant description isolation to reduce prompt-injection risk.
- SQLite transaction handling for critical commerce operations.

---

## Known Limitations

- Restaurant ordering and delivery status are simulated; there is no live POS or delivery-provider integration.
- The database currently uses SQLite; PostgreSQL migration is not implemented.
- ETA is estimated using a city-center baseline of 20 km/h plus dish preparation time.
- Allergen validation depends on catalog metadata. An empty allergen list does not guarantee that a dish is medically verified as allergen-free.
- Four evaluation intents failed due to catalog unavailability.
- Evaluation API cost was not calculated.

---

## AI Usage Log

The initial prototype, including `core.py`, `server.py`, `genie.py`, `eval.py`, tests and documentation, was generated with Claude and iteratively improved using Antigravity. Iterations included authentication hardening, MCP contract testing, agent prompt improvements, evaluation improvements and modular frontend development.

---

## Project Repository

GitHub: https://github.com/raeesa2627/twiggy-genie

**Twiggy Genie — Making food ordering accessible to AI assistants through MCP.**