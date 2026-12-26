# Twiggy Genie
Food ordering over MCP with a chat agent. Live: https://twiggy-genie-bgf5.onrender.com (MCP: `/mcp`)

## Setup
    cd twiggy
    pip install -r requirements.txt
    echo "GEMINI_API_KEY=your_key" > .env   # see .env.example
    python genie.py                          # http://localhost:8000

## Test token (no fixed logins)
    curl -X POST https://twiggy-genie-bgf5.onrender.com/api/eval/token -H "Content-Type: application/json" -d '{"diet":"veg","allergens":["peanut"],"city":"Bengaluru","budget":500}'
Send it as `Authorization: Bearer <token>` to `/mcp`.

## Feature status
- Done: MCP tools, per-user tokens, confirmation flow, diet and allergen rules, chat with tool trace and cart, order status simulator, tests.
- Partial: profile (no sign up, login or address), search filters (no veg filter), replies arrive whole, not word by word.
- Not done: Postgres (SQLite, wiped on redeploy or restart on Render free), separate REST commerce API, G2, G3, bonuses.

## Tests and evals
    python test_core.py
    python eval.py 30    # stop genie.py first

### Eval results
Not run yet.

## AI usage log
Claude (Anthropic) generated the initial code for core.py, server.py, genie.py, index.html, eval.py, the tests and these docs. I ran, deployed and manually tested the app.
