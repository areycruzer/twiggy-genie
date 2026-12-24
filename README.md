# Twiggy Genie

Twiggy Genie is a simulated food-ordering assistant for India AI Open Round 2, AI Engineer Build. It includes a PostgreSQL commerce API, a remote MCP endpoint, and a web chat that invokes the same per-user MCP tools. All checkout and delivery actions are simulated.

## Open the app

[Open the public Vercel app](https://twiggy-genie-alpha-teal.vercel.app) or start a local instance at **http://127.0.0.1:3000**. The public [MCP endpoint](https://twiggy-genie-alpha-teal.vercel.app/mcp) uses the evaluator or signed-in token described below. The live deployment uses Neon and Groq Free with GPT-OSS 20B. Choose **Try the demo** for a fresh isolated account without shared credentials, or choose **Create account** and use a synthetic email and password. The profile controls city, diet, allergens, budget, and demo address. Orders and carts belong to that account.

For a quick walkthrough, set the budget to ₹800 and try **Order something spicy under ₹300**. Review the cart, approve from the preview, and open Orders. Try a quantity change before approval to see that the cart needs a new preview. A fresh-conversation request such as “Make it two” asks which dish first.

## Round 2 review guide

| Area | What to try |
| --- | --- |
| M1 · Profiles and isolation (10) | Start two fresh demo accounts. Set city, diet, allergens, budget and a demo address in Preferences. Each account gets its own cart, history and orders. |
| M2 · Commerce (15) | Ask for a dish under a price and delivery limit. The [MCP search contract](server/commerce/schemas.ts) also accepts cuisine, rating and dietary filters. Menus include open status. Checkout validates it again. |
| M3 · Remote MCP (20) | Use the public evaluator token flow below. An independent MCP client can discover all eight typed tools, preview a cart and place a simulated order after explicit approval. |
| M4 · Genie (20) | Ask “I want rice” and then “Add the second one.” Genie remembers the shown choices. “Make it two” on a populated cart replaces the preview. The chat shows each MCP tool as it runs. |
| M5 · Guardrails (15) | Enable a peanut restriction and try an excluded dish. To exercise the extra approval, use a fresh Pune vegetarian account with no added allergens. Set the budget to ₹5,000 and say “Order 10 Chilli Paneer.” The first click asks for the amount again. |
| M6 · Evaluation (10) | Read the [hosted Groq report](reports/eval-live-vercel-groq.json) for case-by-case tool traces, strict fulfillment, policy checks and provider usage. Reproduce it using the commands below. |
| Engineering (10) | See the [architecture diagram and checkout design](ARCHITECTURE.md), [deployment runbook](DEPLOYMENT.md) and [integration tests](tests/integration.test.ts). |
| Bonus · Tracking and memory | Order updates arrive while Orders is open. When an order reaches Delivered, ask “My usual.” A reorder gets a new preview and checks current restrictions and prices. |

## Local setup

Use Node 22.13+ (Node 24 recommended), npm, PostgreSQL 17, and `unzip`. Docker Compose can start Postgres, or set `DATABASE_URL` for a local instance.

```sh
cp .env.example .env
docker compose up -d postgres
npm ci
npm run db:migrate
npm run db:seed
npm run build
npm start
```

The seed verifies the official archive checksum, enforces original IDs and expected counts, and upserts only the catalog. It extracts evaluator inputs into ignored `.data/`. It will fetch the ZIP if no local archive is supplied. For an offline install, set `DATASET_ZIP` to a verified copy. [Official dataset](https://d2ufls9ug2ki79.cloudfront.net/uploaded/1797832421911-twiggy_genie_v1.zip)

For development run `npm run dev` for the API and `npm run dev:web` for Vite. Both read the application data in Postgres.

### Model modes

With `OLLAMA_URL` and `LLM_MODEL` set, Genie uses a local Ollama model. Start Ollama, pull `qwen3:1.7b`, and set these variables in `.env`.

```dotenv
OLLAMA_URL=http://127.0.0.1:11434
LLM_MODEL=qwen3:1.7b
```

For a hosted provider, clear `OLLAMA_URL` and supply `LLM_BASE_URL`, `LLM_PROVIDER`, `LLM_MODEL` and a server-side `LLM_API_KEY` for a model with structured output support. The app labels rules mode **Guided mode**. A configured model failure surfaces an error. It cannot silently convert a model-required run into a rules run. Local model API fees are zero; hosted cost is reported only when the provider returns it.

## MCP evaluator

Mint a fresh sandbox user. The endpoint accepts exactly a profile, no login or LLM key.

```sh
APP_URL=http://127.0.0.1:3000
curl -fsS "$APP_URL/api/eval/token" \
  -H 'Content-Type: application/json' \
  -d '{"city":"Bengaluru","diet":"veg","allergens":["peanut"],"budget":500}'
```

Use the returned token as `Authorization: Bearer <token>` at `/mcp`. Send both `application/json` and `text/event-stream` in the MCP client's Accept header. Official SDK clients handle that automatically. Eval and external user MCP tokens expire after one day. Mint a signed-in profile's MCP bearer from the web app or `POST /api/mcp/token` with its session cookie.

| Tool | Example input |
| --- | --- |
| `search_restaurants` | `{"query":"dosa","maxTotal":500,"limit":5}` |
| `get_menu` | `{"restaurantId":"R001"}` |
| `add_to_cart` | `{"dishId":"D0001","quantity":1}` |
| `view_cart` | `{}` |
| `preview_order` | `{}` |
| `place_order` | `{"confirmationId":"<ID returned by preview>"}` |
| `track_order` | `{"orderId":"<ID returned by placement>"}` |
| `cancel_order` | `{"orderId":"<ID returned by placement>"}` |

Cart edits use `add_to_cart` with `operation` of `set`, `remove`, or `swap`. A swap supplies the outgoing `replaceDishId` and incoming `dishId`. An `expectedRevision` rejects concurrent changes. For a high-spend order, show the returned total, ask the user, call `preview_order` with the initial ID as `acknowledgeId`, then get a second confirmation before placing with the new ID. Code enforces the token exchange and checkout validity. The MCP host presents consent prompts.

Connect from **MCP Inspector** using Streamable HTTP, URL `http://127.0.0.1:3000/mcp`, and the bearer header. On Node versions compatible with Inspector 2.20.0, the equivalent CLI is below. Keep short-lived bearer values out of shared logs.

```sh
npx @modelcontextprotocol/inspector@2.20.0 --cli "$APP_URL/mcp" \
  --transport http --protocol-era legacy --method tools/list \
  --header "Authorization: Bearer $TWIGGY_EVAL_TOKEN"
```

Retail units in tool filters are rupees. Output amounts use paise. Typical tool errors include `ALLERGEN_BLOCKED`, `DIET_BLOCKED`, `RESTAURANT_CLOSED`, `CONFIRMATION_EXPIRED`, and `CART_CHANGED`. The REST routes include `GET /api/restaurants`, `GET /api/restaurants/:id/menu`, `GET|POST /api/cart`, `POST /api/checkout/preview`, `POST /api/checkout/place`, and `GET /api/orders`. The browser receives authenticated order updates from `GET /api/orders/stream` and falls back to `GET /api/orders` when the event stream is interrupted.

## Verification

With the app running, use a dedicated local database for time-travel integration assertions. This test DB should match the running app's database. The exact commands are below.

```sh
npm run check
npm run smoke:mcp
TEST_DATABASE_URL="$DATABASE_URL" npm run test:integration
npm run test:e2e
npm run eval
npm run eval -- --require-model
```

Run `npx playwright install chromium` if Chrome or Playwright Chromium is absent. Tests default to `APP_URL=http://127.0.0.1:3000`. Set it for a separate run or hosted deployment. Set `TEST_DATABASE_URL` only for a controlled test database. Executing the integration suites sequentially avoids shared per-address request limits.

The eval runner reads all 40 official cases by default, creates separate profiles, sends requests through Genie and authenticated MCP, and measures outcomes in browser-visible responses and server state. It preserves catalog mismatches in the denominator. Reports are emitted to `reports/eval-model.json` and `reports/eval-rules.json`. See [Architecture](ARCHITECTURE.md) and [Deployment](DEPLOYMENT.md).

## Verification results

The current app revision passed 41 PostgreSQL and HTTP integration tests and 10 local Playwright checks across desktop and mobile. The live host passed four browser checks covering event-based tracking, account isolation and polling fallback, plus 25 selected integration checks for remote MCP and commerce. Its HTTPS smoke exercised all eight MCP tools, and independent MCP Inspector verified typed discovery and a live menu response. A local container also started from migrations and the organizer seed and passed the checkout smoke test.

A live order progressed from Placed to Delivered across three SSE connections. Groq then previewed the remembered dish without placing a second order. A separate live conversation kept its cart empty until the user selected the second suggestion and confirmed that the preview contained that exact dish. [App revision CI](https://github.com/areycruzer/twiggy-genie/actions/runs/51664330057)

| Mode | Fulfilled | Violations | Mean tools | Mean latency | p95 latency | Total model API fees |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Ollama Qwen3 1.7B, current revision | 34/40 (85%) | 0 | 3.10 | 629.8 ms | 1108 ms | USD 0.00 |
| Guided mode, current revision | 34/40 (85%) | 0 | 3.30 | 18.7 ms | 32 ms | USD 0.00 |
| Hosted Groq baseline | 34/40 (85%) | 0 | 2.675 | 2368.2 ms | 4306 ms | Provider did not report a charge |

The six unfulfilled cases are 5, 6, 15, 20, 29 and 34. The preflight found unavailable exact dish, restaurant, or price matches in the provided data. These stay in the denominator. Genie can offer other dishes within the unchanged safety and price constraints and awaits a separate choice to add one. The separate software tests exercise the intended high-spend and catalog safety paths. Local model API fees exclude hardware and electricity.

- [Model eval results](reports/eval-model.json)
- [Rules eval results](reports/eval-rules.json)
- [Independent local MCP Inspector result](reports/mcp-inspector.json)
- [Independent live MCP Inspector result](reports/mcp-inspector-live.json)
- [Hosted Groq eval](reports/eval-live-vercel-groq.json)
- [Hosted Groq recheck on the current revision](reports/eval-live-vercel-groq-round2.json)
- [Hosted Vercel rules baseline](reports/eval-live-vercel-rules.json)

The complete hosted baseline recorded GPT-OSS 20B usage on all 40 first turns. At the published developer rates, its 17,066 input and 3,703 output tokens are equivalent to about USD 0.00423 total, or USD 0.000106 per case. This is a list-price estimate. The run used Groq Free. Hosted latency excludes intentional quota pacing. [Groq model pricing](https://console.groq.com/docs/models)

The current hosted revision used the same Groq model on all 12 rechecked cases. The set deliberately contains all six catalog gaps plus six fulfillable cases. All six fulfillable cases passed. All six catalog gaps left the cart untouched, with three offering other dishes under the current constraints. No constraint violations were recorded. This subset verifies the new hosted behavior within the free-tier request limit. The full 40-case rerun of this revision is the local model report above.

## AI usage

Codex assisted with organizer-brief research, platform choices, application implementation, test design and debugging. The local Qwen model classifies runtime intent. The original food illustration was generated for this project. The checkout invariants are application code. Recorded tests include policy enforcement, concurrency, preapproval, real HTTP MCP discovery and tool calls, model-backed official intents, and desktop/mobile browser flows. The participant should review this implementation and append their own review and demo notes before attesting or recording the walkthrough.
