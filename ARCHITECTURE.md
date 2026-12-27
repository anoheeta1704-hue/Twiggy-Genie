# Architecture
    Browser -> /api/chat (agent) -> MCP client -> /mcp -> core.ts
    Claude, Cursor, Inspector ----------------> /mcp -> core.ts
    REST clients ---------------------------> /api/* -> core.ts
One Node process. `core.ts` holds every ordering rule, so no entry point can skip them.

## Decisions
- **Confirmation id in code:** random, expires in 5 minutes, single use, tied to a fingerprint of cart, total and session allergies. A prompt cannot forge it.
- **Model cannot order:** the Genie agent never receives `place_order`. The server calls it after the user's own "yes".
- **Injection:** restaurant descriptions are never returned by any tool. No tool changes the delivery address.
- **Above ₹2,000:** the first preview returns no confirmation id.
- **Ask or act:** the prompt asks for one question when a request is vague. This is model behaviour, measured by the evals.

## Limits
- External MCP clients can call `place_order` after `preview_order`; waiting for the user's yes depends on that client.
- Delivery distance is measured from the city centre; the typed address is not geocoded.
- State is cached in memory and written to Postgres, so run one instance only. Confirmation ids and chat history are lost on restart.
