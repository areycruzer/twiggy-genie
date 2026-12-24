# Twiggy Genie architecture

Twiggy Genie is an original simulated food-ordering app for the India AI Open AI Engineer Build track.

```mermaid
flowchart LR
  Browser["React browser app"] -->|"Cookie-authenticated NDJSON"| Chat["Genie turn coordinator"]
  Browser -->|"Cookie-authenticated JSON"| REST["Commerce REST"]
  Browser -->|"Cookie-authenticated SSE subscription"| REST
  Chat -->|"Classify food intent"| Model["Local Ollama or hosted LLM"]
  Chat -->|"Per-turn bearer, HTTP"| MCP["Streamable HTTP /mcp"]
  Host["Inspector or another MCP client"] -->|"Evaluator bearer"| MCP
  REST --> Commerce["Shared commerce services"]
  MCP --> Commerce
  Commerce --> PG[("PostgreSQL")]
  Chat -->|"History, numbered choices, pending state, lease, delivered orders"| PG
```

## Boundaries and data model

| Data | Owner and use |
| --- | --- |
| Users, profiles, tokens | Account, diet, allergens, city, address, coordinates and budget. Tokens are opaque, stored by digest, and restricted by edge and expiry. |
| Restaurants, dishes | Organizer dataset with original IDs. The catalog selects named structured fields and leaves descriptions behind. |
| Carts, cart items | One active cart and restaurant per user. Edits advance the revision and retain tighter diet, allergy and spend rules. |
| Previews | Scoped to the account, cart and profile revisions. Expiring record with the immutable item and price snapshot and high-spend state. |
| Orders | One order per consumed confirmation. The simulator materializes elapsed stages and persists cancellation. |
| Conversations, messages | User-scoped transcript, short lease to serialize turns, shown dish choices, and a reference to the preview shown in the browser. |

## From request to order

1. Genie asks an optional structured-output model to classify a user turn. It combines that intent with bounded parsing for quantities, explicit price limits and supported allergen language. Only the server selects tool parameters and the order boundary. The terminal or browser user can run in labeled rules mode without a model.
2. The chat coordinator calls the same MCP server as external clients. The Node process uses loopback HTTP with a short-lived bearer. The Vercel function uses the SDK's in-memory transport with the authenticated user already bound to the server instance. External clients still use `/mcp` over Streamable HTTP. Search and menu queries return factual dataset fields.
3. A cart mutation checks current profile restrictions, restaurant availability, price and quantity. Preview calculates totals and ETA in code. The web chat stores the resulting ID and stops for a later authenticated user choice.
4. Ordinary external MCP clients pass the preview ID after their own user approval. Over ₹2,000, the first preview ID must be exchanged for an orderable ID through an amount-specific acknowledgement. Genie requires two separate user actions for that exchange and placement.
5. Placement locks rows in profile/cart/confirmation order on one PostgreSQL connection. It checks ownership, validity, price, availability and revisions, creates the order, consumes the preview and clears the cart in the same transaction. A unique order constraint on preview ID prevents duplicate placement. The simulator derives the current phase from persisted time and stage duration. Cancellation is available before preparation.
6. HTTP error bodies and MCP tool errors have machine-readable codes. MCP error details use a JSON text content block to remain compatible with clients validating the success output schema. Chat exposes the tool decisions and outcome without exposing bearer values.

Prices are integer paise with zero simulated fees, and payable totals enforce both default and explicit caps. ETA is maximum item preparation plus ceiling Haversine travel time at 25 km/h. City-only profiles start at documented city centers. This prototype uses the dataset's `is_open` flag and shows the printed hours as information. Moving outside the supported meal constraints requires an explicit profile edit or a new user choice.

## Walkthrough points

- Open the live cart and preview for a valid request. Edit the quantity and show that the old confirmation cannot buy the changed cart. Demonstrate two user turns with an amount above ₹2,000.
- Start a fresh account and ask “make it two”. Repeat after adding an item. The first path asks for a dish and the second modifies the cart and generates a new preview.
- Ask “I want rice” and choose the second option. Try a named dish from an unavailable restaurant to see the difference between a suggestion and a cart action.
- Show the initial strict MCP client failure caused by structured error output that did not match the success schema, then the fixed text-error contract and independent Inspector pass. In evals, show the Pune fixture that asks for an absent Paneer Biryani and the distinct high-spend test with a real in-city dish.
- Watch the order status update in the Orders panel after checkout. The stream reconnects with a fresh snapshot. PostgreSQL timestamps and cancellation state recover the stage after a restart.
- Ask “My usual” after delivery. Genie uses the current account’s delivered orders and rechecks the remembered dish through MCP. “Order my usual” starts a fresh approval. Another account sees its own history.

## Trade-offs

The app has one conversation and one restaurant per active cart. Rate limits are in-process. The structured-output model classifies user text. The coordinator streams MCP activity as it happens and sends the completed response as text chunks. Preference memory ranks dish IDs by repeat appearances in recent delivered orders. The provider receives the current message without purchase history. Tracking uses bounded SSE connections with status reconciliation and periodic heartbeats. If the stream is interrupted, the browser retrieves orders by short polling while it reconnects. Checkout and delivery are simulated.
