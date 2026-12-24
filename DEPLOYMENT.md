# Round 2 deployment and submission

The [public Vercel app](https://twiggy-genie-alpha-teal.vercel.app) and its [HTTPS MCP endpoint](https://twiggy-genie-alpha-teal.vercel.app/mcp) were checked without Vercel login. The live health check reports 120 restaurants and 3,000 dishes. The six browser tests and the checkout flow through all eight authenticated tools passed. The public deployment uses Groq Free with GPT-OSS 20B. The hosted model run verified AI output on all 40 intents, fulfilled 34 and recorded zero constraint violations. All eight MCP tools passed the live smoke flow and 25 selected live MCP integration tests passed. [Hosted Groq eval](reports/eval-live-vercel-groq.json) · [Hosted rules baseline](reports/eval-live-vercel-rules.json)

## Deploy from a fresh remote repo

1. Use a fresh public GitHub repository containing this repo's genuine commit history. Include README.md, ARCHITECTURE.md, package lock, migrations, tests and sanitized eval reports. Keep `.env`, raw datasets, tokens, and local logs ignored.
2. Use an authorized long-running Node/Docker service with persistent PostgreSQL. The Dockerfile installs `unzip`, builds the app, and runs idempotent migration and seed before starting the server. Attach PostgreSQL 17 with enough lifetime for the submission window. For a noncontainer build, run `npm ci && npm run build` and use the Dockerfile's command as the start sequence.
3. Set these values in the host's secret/config manager:
   - `DATABASE_URL` for persistent PostgreSQL. Use your host's required TLS settings.
   - `HOST=0.0.0.0`, host-provided `PORT`, `NODE_ENV=production`, `TRUST_PROXY=1` for one trusted proxy, and `PUBLIC_ORIGIN=https://your-actual-host`.
   - `LLM_API_KEY`, `LLM_MODEL`, `LLM_BASE_URL`, `LLM_PROVIDER` for an authorized reachable model. Local Ollama is appropriate only on a host that runs or securely reaches Ollama.
   - Optional `ORDER_STAGE_SECONDS` and `PREVIEW_TTL_SECONDS`. Default 30 seconds per stage and five minutes per preview.
4. Set the HTTP readiness path to `/healthz`. Wait until it reports 120 restaurants, 3,000 dishes and model mode. Inspect production startup logs without disclosing credentials. Request the deployed site from a fresh browser context and verify HTTPS cookies and tools. A host that sleeps or expires before the judging window cannot serve as the final submission URL.
5. Run a hosted smoke test with `APP_URL=https://your-actual-host npm run smoke:mcp`. Independently run MCP Inspector with a fresh evaluator token. In a private browser window use the demo login, check chat tool events, quantity change, cart preview, and placement. Run `APP_URL=https://your-actual-host npm run eval -- --require-model` before claiming model-backed production results.

The app uses same-process loopback HTTP between Genie and MCP. Choose a persistent service where the app owns a listening port. Keep the public host and model quota usable through January 31. [Render web services](https://render.com/docs/web-services) · [Render free service limits](https://render.com/docs/free)

## Vercel and Neon

The Vercel project serves Vite assets from the CDN and rewrites `/api/*`, `/healthz` and `/mcp` to one Express function in Singapore. Its internal Genie tool calls use the same MCP server and handlers through a linked in-process transport. External MCP clients use HTTPS with per-user bearer authentication. The Node and Docker entry point continues to use HTTP loopback for internal tools.

Attach persistent PostgreSQL to the production environment. Seed it from a trusted release environment with `npm run db:migrate` and `npm run db:seed` against the direct connection, and use the pooled `DATABASE_URL` for the running app. Run migrations outside the Vercel build so new builds and previews do not write to production.

On an enabled Vercel AI Gateway project, set `LLM_PROVIDER=vercel-ai-gateway` and `LLM_MODEL` to an authorized structured-output model. The AI SDK uses the project's OIDC credentials in production. An OpenAI-compatible model provider can instead use the configured `LLM_API_KEY`, `LLM_BASE_URL` and `LLM_MODEL` in the Vercel dashboard. With no model configuration, the live UI explicitly identifies rules mode and still supports ordering and MCP.

Run `vercel build --prod` to inspect the production-shaped static and function outputs. Deploy with `vercel deploy --prod`, then repeat the health, browser and MCP checks against the public alias. [Vercel Express](https://vercel.com/docs/frameworks/backend/express) · [Vercel CLI integration](https://vercel.com/docs/cli/integration) · [Vercel AI Gateway authentication](https://vercel.com/docs/ai-gateway/authentication-and-byok)

## Groq Free model on Vercel

Save a [Groq Free API key](https://console.groq.com/keys) as the Sensitive Production variable `LLM_API_KEY` in [Vercel environment settings](https://vercel.com/areycruzers-projects/twiggy-genie/settings/environment-variables). Set the nonsecret configuration below for that environment.

| Key | Value |
| --- | --- |
| `LLM_PROVIDER` | `groq` |
| `LLM_BASE_URL` | `https://api.groq.com/openai/v1` |
| `LLM_MODEL` | `openai/gpt-oss-20b` |

Create a candidate with `vercel deploy --prod --skip-domain`. Check `/healthz` and run one authenticated Genie chat turn against that deployment. Confirm the usage event names Groq and the selected model before promoting it. After promotion, exercise public checkout and rerun the 40 official cases. The spacing flag applies separately to each model-using text turn and keeps the suite within the published Free request limit. [Groq Structured Outputs](https://console.groq.com/docs/structured-outputs) · [Groq rate limits](https://console.groq.com/docs/rate-limits)

```sh
APP_URL=https://twiggy-genie-alpha-teal.vercel.app npm run smoke:mcp
APP_URL=https://twiggy-genie-alpha-teal.vercel.app npm run eval -- --require-model --model-spacing-ms=7500
```

## Portal handoff

The participant portal listed **27 December 2026 at 11:59 p.m. IST** when the brief was verified. It requires a public repo, live URL and a three-line description. Check both URLs before submitting. Present the sandbox demo access in the README, and keep the app accessible through January 31. [Participant portal](https://indiaaiopen.acciojob.com/aiopen/#submit)

Suggested three lines after the live checks pass:

```text
Twiggy Genie is a food-ordering simulator for six cities with 120 restaurants and 3,000 dishes.
The web chat and external MCP clients share per-user tools, budget and dietary checks, and a confirmed checkout.
Orders can be tracked or cancelled. The repo documents setup, architecture, tests and results from all 40 supplied intents.
```

Before the walkthrough, review why confirmation IDs are expiring and scoped, why the model cannot place an order by itself, and how you handled the catalog mismatches in the eval suite.
