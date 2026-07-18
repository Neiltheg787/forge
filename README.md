# Forge

**Your conversational AI engineering teammate.**

Forge is a full-stack AI engineering copilot for developers. It can answer engineering questions, debug production issues, research live documentation, search previous engineering knowledge, explain code, investigate incidents, summarize GitHub changes, and remember useful decisions through natural conversation.

Forge is powered by:

- **Moss** for long-term semantic engineering memory.
- **Bright Data** for live public research and cited evidence.
- **Gemini / Google GenAI** for chat, synthesis, and voice reasoning.
- **Firebase, Firestore, Cloud Storage, Auth0 Token Vault, and LiveKit** for app state, auth, connected integrations, and realtime voice.

## Architecture

```mermaid
flowchart TD
  User["Developer"] --> Web["Next.js Web App"]
  User --> Desktop["Electron Desktop App"]
  Web --> Backend["FastAPI Backend"]
  Desktop --> Backend
  Web --> Agent["Forge Agent Service"]
  Desktop --> Agent
  Agent --> Gemini["Gemini / Google GenAI"]
  Agent --> Moss["Moss Semantic Memory"]
  Agent --> BrightData["Bright Data SERP + Web Unlocker"]
  Backend --> Firebase["Firebase Auth + Firestore"]
  Backend --> Storage["Cloud Storage"]
  Backend --> Auth0["Auth0 Token Vault"]
  Agent --> LiveKit["LiveKit Voice"]
  BrightData --> PublicWeb["Docs, GitHub Issues, CVEs, Stack Overflow, Status Pages"]
```

## Features

- Conversational engineering assistance for debugging, architecture, code explanation, and incident investigation.
- Automatic Moss memory search before each response.
- Automatic Bright Data research when current or external information is needed.
- Evidence synthesis with citations for live sources.
- Long-term memory storage for decisions, incidents, fixes, architectural discussions, user preferences, and recurring problems.
- Workflow creation and execution through the existing web, backend, agent, and desktop architecture.
- Live voice sessions through LiveKit.
- Connected app actions through Auth0 Token Vault-backed integrations.

## Reasoning Loop

Forge follows the same production loop for chat turns and tool calls:

```mermaid
flowchart LR
  A["User request"] --> B["Search Moss"]
  B --> C["Determine external knowledge need"]
  C -->|Needed| D["Use Bright Data"]
  C -->|Not needed| E["Combine context"]
  D --> F["Fetch and summarize sources"]
  F --> E
  E --> G["Reason"]
  G --> H["Respond with citations / memory indicator"]
  H --> I["Store useful memory in Moss"]
```

## Bright Data Integration

Forge uses Bright Data as the live research engine. The agent:

- Builds targeted search queries for documentation, GitHub Issues, release notes, Stack Overflow, CVEs, security advisories, vendor docs, status pages, and public incident reports.
- Uses Bright Data SERP API to find candidate sources.
- Uses Bright Data Web Unlocker to fetch the most relevant pages.
- Extracts useful page text, summarizes relevant content, and returns citations.
- Treats retrieved information as evidence, not unquestioned truth.

Required variables:

```bash
BRIGHT_DATA_API_KEY=
BRIGHT_DATA_SERP_ZONE=serp_api1
BRIGHT_DATA_WEB_UNLOCKER_ZONE=web_unlocker1
```

## Moss Integration

Forge uses the official Moss Python SDK as the source of truth for long-term engineering memory. Memories are organized by user namespace using per-user Moss indexes.

Supported tools:

- `storeMemory()`
- `searchMemory()`
- `updateMemory()`

Memory entries include:

- `title`
- `summary`
- `tags`
- `timestamp`
- `technologies`
- `conversation`
- `resolution`

Forge rejects obvious secrets before storing memory. Firestore is used only as an optional local fallback/cache when Moss credentials or the SDK are unavailable.

Required variables:

```bash
MOSS_PROJECT_ID=
MOSS_API_KEY=
MOSS_INDEX_PREFIX=forge-memory
```

`MOSS_API_KEY` is passed to the Moss SDK as the project key. `MOSS_PROJECT_KEY` is also supported as an alias.

## Installation

Prerequisites:

- Node.js 20+
- pnpm 9+
- Python 3.10+
- Firebase project
- Moss project credentials
- Bright Data API key and zones
- Gemini API key
- LiveKit project for voice features

Install JavaScript dependencies:

```bash
corepack enable
pnpm install --frozen-lockfile
```

Install Python dependencies:

```bash
python3 -m venv .venv
source .venv/bin/activate
pip install -r backend/requirements.txt
pip install -r agent/requirements.txt
```

## Environment Setup

Copy the root example and fill in the values:

```bash
cp .env.example .env
```

Important groups:

- Firebase web config: `NEXT_PUBLIC_FIREBASE_*`
- Firebase Admin / Google Cloud: `GOOGLE_APPLICATION_CREDENTIALS`, `ECHO_GCS_BUCKET`, `ECHO_GCP_PROJECT_ID`
- Model provider: `GEMINI_API_KEY`
- Moss: `MOSS_PROJECT_ID`, `MOSS_API_KEY`
- Bright Data: `BRIGHT_DATA_API_KEY`, `BRIGHT_DATA_SERP_ZONE`, `BRIGHT_DATA_WEB_UNLOCKER_ZONE`
- LiveKit: `LIVEKIT_URL`, `LIVEKIT_API_KEY`, `LIVEKIT_API_SECRET`, `LIVEKIT_AGENT_SECRET`
- Auth0 Token Vault: `AUTH0_DOMAIN`, `AUTH0_CLIENT_ID`, `AUTH0_CLIENT_SECRET`, `AUTH0_AUDIENCE`

Some environment variable names retain legacy internal identifiers for compatibility. Do not rename them unless you also update the consuming code.

## Local Development

Run the web app:

```bash
cd apps/web
pnpm run dev
```

Run the backend:

```bash
cd backend
PYTHONPATH=../agent uvicorn main:app --reload --host 0.0.0.0 --port 8000
```

Run the Forge agent service:

```bash
cd agent
uvicorn main:app --reload --host 0.0.0.0 --port 8083
```

Run the desktop app:

```bash
cd apps/desktop
pnpm run dev
```

Default local URLs:

- Web: http://localhost:3000
- Backend: http://localhost:8000
- Agent: http://localhost:8083
- Desktop dev server: http://localhost:5173

## Demo Walkthrough

1. Sign in to the web app.
2. Open the dashboard chat.
3. Ask: “Have we solved this before?” to exercise Moss semantic memory.
4. Ask: “Research the latest release notes for this SDK and summarize breaking changes.” to exercise Bright Data search, fetch, extraction, and citations.
5. Ask Forge to remember an architecture decision; verify future turns show the Moss memory indicator.
6. Open Forge Voice to test the LiveKit voice path.
7. Connect an integration through Auth0 Token Vault if the demo includes external app actions.

During chat turns, the UI streams subtle statuses such as:

- Searching memory...
- Comparing previous incidents...
- Researching live sources...
- Reading documentation...
- Reasoning...
- Saving memory...

## Deployment

The project keeps the existing service boundaries:

- Web frontend: deploy `apps/web`.
- Backend API: deploy `backend`.
- Agent service: deploy `agent`.
- Desktop app: package from `apps/desktop`.

For Cloud Run-style deployments:

1. Build and push containers for the web, backend, and agent services.
2. Set all required environment variables on the target services.
3. Grant the backend and agent service accounts access to Firestore and Cloud Storage.
4. Configure allowed CORS origins with `FRONTEND_ORIGIN` or `CORS_ORIGINS`.
5. Configure `NEXT_PUBLIC_API_URL` and `NEXT_PUBLIC_ECHO_AGENT_URL` to point at deployed backend and agent URLs.
6. Configure LiveKit webhook/agent secrets if voice is enabled.
7. Validate `/health` or service startup logs before routing traffic.

## Verification

Recommended checks before release:

```bash
pnpm run build
pnpm run build:desktop
python3 -m py_compile agent/routers/chat.py agent/echo_prism_agent/integrations/moss_memory.py agent/echo_prism_agent/integrations/bright_data.py
```

For runtime smoke tests, start the web, backend, and agent services locally with `.env` configured, then open the dashboard chat and send one memory-oriented prompt and one live-research prompt.
