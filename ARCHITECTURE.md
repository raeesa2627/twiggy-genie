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
- Genie's model is not given place_order; the app calls it after "yes". External MCP clients do get the tool, so there the user's yes relies on the client.
- Over ₹2,000 needs `confirm_large`; an external client's model could set it itself.
- Restaurant descriptions are never returned, which blocks injection from that field.
- ETA assumes the city centre and 20 km/h. Chat history is in memory.
- Passwords are salted and hashed (PBKDF2). Accounts are stored separately from tokens.
