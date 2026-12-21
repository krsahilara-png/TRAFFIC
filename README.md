# UrbanFlow — Bhopal Traffic Intelligence Platform

UrbanFlow is a modular smart-city traffic simulation, adaptive signal control, predictive ETA, emergency green-corridor preemption, and benchmarking command center modeled on real OpenStreetMap intersections and arterial corridors in **Bhopal, Madhya Pradesh, India**.

## Architecture Overview

```text
urbanflow/
  src/
    components/          # Layout shell, data-source badges, shared controls
    map/                 # Interactive dark Leaflet + OpenStreetMap Bhopal map
    pages/               # All 17 command-center operational views
    cities/              # Validated immutable CityRegistry (Bhopal operational + non-op fixtures)
    realtime/            # Versioned WebSocket 2.0-delta encoding & state sync
    simulation/          # Discrete-time traffic engine, Dijkstra/A*, adaptive signals, benchmarks
    traffic/             # Real Bhopal 14-junction, 20-segment OSM road graph
    services/            # Typed REST API client
    hooks/               # Real-time WebSocket + Firebase Auth + DB sync hook
    db/                  # Drizzle ORM PostgreSQL schema, pool, and query layer
    lib/                 # Firebase Auth client & Admin token verifier
    middleware/          # Express Bearer ID-token auth & rate-limit middleware
    types/               # Shared domain TypeScript interfaces
  server.ts              # Live Express + WebSocket (2.0-delta) + Vite full-stack server (port 3000)
  backend/               # Standalone Python FastAPI + OpenCV + Algorithms backend
    app/
      core/              # Environment settings
      schemas/           # Shared Python domain models
      traffic/           # Bhopal geographical network graph
      algorithms/        # Dijkstra/A* + BPR ETA + Adaptive/Spillback signal control
      computer_vision/   # OpenCV / YOLOv8 / ByteTrack anonymous tracking interface
      main.py            # FastAPI app & REST endpoints
    tests/               # Python unittest verification suite
  IMPLEMENTATION_STATUS.md
```

## Honest Data Provenance Policy

UrbanFlow never presents simulated numbers as real municipal traffic feeds. Every metric and view explicitly labels its source:
- `REAL_OSM_GEOMETRY`: Real Bhopal coordinates and Haversine road lengths.
- `SIMULATED`: Computed live by the discrete-time traffic engine.
- `PREDICTED`: Estimated via Dijkstra/A* + BPR volume-delay + signal delay formulas.
- `SAMPLE_TEST_MODE`: Browser Canvas CV test bench and experimental RL policy stub.
- `PERSISTED_DB`: Operator records saved to PostgreSQL.

## Local Setup & Commands

### 1. Live Full-Stack Web App (React + Express + WebSocket + PostgreSQL)

```bash
npm install
npm run dev        # Starts Express + Vite + WebSocket on http://localhost:3000
npm run lint       # TypeScript strict type-check (tsc --noEmit)
npm run build      # Production Vite bundle
```

### 2. Standalone Python FastAPI Backend & Tests

```bash
python3 -m unittest discover -s backend/tests -v

# Optional: run FastAPI locally
python3 -m venv .venv
source .venv/bin/activate
pip install -r backend/requirements.txt
uvicorn app.main:app --app-dir backend --reload --port 8000
```

### 3. Database, Identity & Map Tiles

- UrbanFlow uses **Cloud SQL for PostgreSQL** via Drizzle ORM (`src/db/schema.ts`, `src/db/drizzle.config.ts`) as its sole authoritative persistent database and **Firebase Authentication** (`firebase-applet-config.json`) for verified operator identity.
- Geospatial traffic visualization uses **Leaflet** with keyless OpenStreetMap Standard (`tile.openstreetmap.org`) raster tiles and offline vector fallback (no Google Maps or Mapbox API key is required).
