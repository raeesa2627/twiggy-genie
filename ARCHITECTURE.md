# Architecture
```mermaid
flowchart LR
  B[Browser] -->|/chat| G[Genie agent]
  G -->|tool calling| L[Gemini]
  G -->|MCP + bearer token| M[MCP server /mcp]
  X[Claude / Cursor / Inspector] --> M
  M --> C[core.py: commerce and guardrails] --> S[(SQLite)]
  C --> J[dataset JSON]
```
Genie and the MCP server run in one process.

## Data model
A key-value table: `user:<sha256 token>` (diet, allergens, city, budget, location, cart), `confirm:<id>` (user, cart, total, expiry), `order:<id>` (user, total, time, cancelled).

## Trade-offs
- Rules live in core.py, so no prompt or client can skip allergen, diet or closed-restaurant checks.
- Confirmation ids are stored server-side, single use, 5 minutes, tied to user and cart.
- The server requires `confirm_order` before `place_order`, plus `confirm_large_order` for totals over ₹2,000. Placement consumes the confirmation and creates the order in one transaction.
- Confirmation tools define an explicit protocol boundary. A backend cannot independently prove that a human said yes when an MCP client invokes a confirmation tool. External MCP clients remain responsible for obtaining human consent before calling it.
- Chat sessions are keyed by authenticated user id, expire after 30 minutes of inactivity, and retain at most 24 history entries.
- Cart mutations, previews, and order placement share a database lock and transaction boundary. Agent turns serialize per authenticated user while unrelated users can proceed concurrently.
- An external MCP client can invoke `confirm_order` and `confirm_large_order` itself. The server enforces the confirmation protocol, but cannot prove that a human provided consent.
- Restaurant descriptions are never returned, which blocks injection from that field.
- ETA assumes the city centre and 20 km/h. Chat history is in memory.
- Passwords are salted and hashed (PBKDF2). Accounts are stored separately from tokens.
