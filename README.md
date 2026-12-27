# Twiggy Genie
AI-powered Indian food ordering platform over MCP (`Streamable HTTP`) with a dark cinematic web interface and Gemini tool-calling agent. Live: https://twiggy-genie-bgf5.onrender.com (MCP: `/mcp`)

## Setup
```bash
cd twiggy
pip install -r requirements.txt
echo "GEMINI_API_KEY=your_key" > .env   
python genie.py                          # http://localhost:8000
```

### Production Environment Variables
- `GEMINI_API_KEY`: Required for `/chat` and `eval.py`.
- `COOKIE_SECURE=1`: Enforce `Secure` flag on `twiggy_session` and `twiggy_csrf` cookies in HTTPS deployments.
- `TRUST_PROXY_HEADERS=1`: Enable **only** when deployed behind a trusted reverse proxy (e.g. Render) that strips/overwrites client-supplied `X-Forwarded-Proto` headers.

## Logins and Test Tokens
Demo login: `demo@twiggy.test` / `demo-pass-123` (veg, peanut allergy) # only for testing, first sign up then login

External MCP / eval token:
```bash
curl -X POST https://twiggy-genie-bgf5.onrender.com/api/eval/token \
  -H "Content-Type: application/json" \
  -d '{"diet":"veg","allergens":["peanut"],"city":"Bengaluru","budget":500}'
```
Send it as `Authorization: Bearer <token>` to `/mcp`.

## Feature Status
- **Done**: Cookie-only browser auth (`/api/session/login`, `/api/session/signup`, `/api/me`, `/api/logout`) with `HttpOnly`, `SameSite=Lax`, `X-CSRF-Token`, and `Origin` checks; bearer-token MCP tools (`/mcp`); server-side diet, allergen, closed-restaurant, budget, and 2-step `> ₹2,000` order confirmation guardrails; dark-themed modular frontend (`static/css/`, `static/js/`, `static/assets/images/`) with restaurant discovery, restaurant profile modal, Genie AI NDJSON chat with visible tool trace, cart/checkout, and live order tracking/cancellation; 43 automated tests.
- **Partial**: Replies arrive per-turn rather than token-by-token; 6 bespoke dark food images are included locally and shared across cuisines.
- **Not done**: Postgres migration (SQLite is used locally).

## Tests & Evaluations
```bash
cd twiggy
python test_core.py
python test_genie_session.py
python test_mcp_auth.py
python test_mcp_contract.py
python test_api_phase1.py
python eval.py 26    # stop genie.py first
```

### Regression Suite (45/45 passing)
- `test_core.py`: 16/16 OK
- `test_genie_session.py`: 2/2 OK
- `test_mcp_auth.py`: 4/4 OK
- `test_mcp_contract.py`: 8/8 OK
- `test_api_phase1.py`: 15/15 OK

### Eval Results (`python eval.py 26`, `gemini-3.5-flash-lite`)
- **Baseline**: `20/26` (76.9%), `0` violations, `0` errors, avg tool calls `2.9`, avg latency `9.7s`, tokens `110,284` in / `1,817` out
- **Final**: `22/26` (84.6%), `0` violations, `0` errors, avg tool calls `2.8`, avg latency `7.9s`, tokens `115,231` in / `1,773` out, cost unavailable (`PRICE_IN`/`PRICE_OUT` not configured). The remaining 4/26 intents (`5, 6, 15, 20`) are genuine catalog unavailability in the dataset (0 violations, 0 invented dishes).

## AI Usage Log
Initial prototype (`core.py`, `server.py`, `genie.py`, `eval.py`, initial tests/docs) was generated with Claude and iterated/hardened with Antigravity (cookie+CSRF browser auth, search ranking & agent prompt fixes, MCP contract tests, and modular dark UI).
