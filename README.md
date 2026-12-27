# Twiggy Genie
Food ordering for AI assistants: a commerce API, an MCP server and a web agent sharing one rules engine. See `ARCHITECTURE.md`.

## Run
Needs Node 20+. PowerShell:

    npm i
    $env:LLM_API_KEY="your-groq-key"
    npm start

Open http://localhost:3000.

| Variable | Purpose |
|---|---|
| `LLM_API_KEY` | Needed for chat (free at console.groq.com) |
| `LLM_URL`, `LLM_MODEL` | Optional: another OpenAI-compatible provider |
| `DATABASE_URL` | Optional Postgres; without it data is lost on restart |

## Test token and MCP
    Invoke-RestMethod -Method Post -Uri http://localhost:3000/api/eval/token -ContentType "application/json" -Body '{"diet":"veg","allergens":["peanut"],"city":"Pune","budget":500}'

Connect any MCP client to `/mcp` (Streamable HTTP) with `Authorization: Bearer <token>`.
For MCP Inspector: `npx @modelcontextprotocol/inspector`.

Tools: search_restaurants, get_menu, add_to_cart, view_cart, preview_order, place_order, track_order, cancel_order.

## Guardrails
Diet and allergens are checked in code at add, preview and place. Limits said in chat (budget, allergies) are read by code.
The agent cannot call place_order. Restaurant descriptions are never sent to any client.

## Test and evaluate
    npm test
    npm run eval    # with the server running; writes evals/RESULTS.md

## Deploy
`render.yaml` is included. Set `DATABASE_URL` and `LLM_API_KEY`.

## Extras
Streaming replies, "your usual" from past orders, voice (Chrome, Speak button), live order status, Hinglish, and group orders:
add a dish, press "Invite friends" and share the link. Links last one hour. Only the host can place the order.
