# Round 2 deployment and submission

This workspace contains a complete local build. The repo and production URL must be publicly reachable before submission.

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

## Portal handoff

The participant portal listed **27 December 2026 at 11:59 p.m. IST** when the brief was verified. It requires a public repo, live URL and a three-line description. Check both URLs before submitting. Present the sandbox demo access in the README, and keep the app accessible through January 31. [Participant portal](https://indiaaiopen.acciojob.com/aiopen/#submit)

Suggested three lines after the live checks pass:

```text
Twiggy Genie is a food-ordering simulator for six cities with 120 restaurants and 3,000 dishes.
The web chat and external MCP clients share per-user tools, budget and dietary checks, and a confirmed checkout.
Orders can be tracked or cancelled. The repo documents setup, architecture, tests and results from all 40 supplied intents.
```

Before the walkthrough, review why confirmation IDs are expiring and scoped, why the model cannot place an order by itself, and how you handled the catalog mismatches in the eval suite.
