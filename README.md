# FloorOps

Restaurant run-of-show, floor layout, and reservation platform built with **Node.js (Express)**, **React (Vite)**, and **Amazon DynamoDB**. Runs locally in Docker (with DynamoDB Local) and on **AWS Amplify Gen 3** (Free/Basic plan).

## Core Views

- **Reservation View** (`/`, public): Published timeslots, available seat capacity (`N=200` default) and table count (`M=20` default), idempotent guest/vendor reservations, and cancellation.
- **Restaurant View** (`/restaurant`, `host` / `manager` / `ops`): Color-coded floor layout (`available`, `reserved`, `occupied`, `pending_cleanup`), best-fit occupancy packing advisor, live `N`/`M` capacity configuration, and seating controls.
- **Observability Console** (`/observability`, `ops`): Google SRE Four Golden Signals (`Latency`, `Traffic`, `Errors`, `Saturation`) and live debug log tail.

## Quick Start & Root Scripts

| Script | Purpose | Example |
|---|---|---|
| `./start-local.sh` | Start Docker + DynamoDB Local (`http://localhost:3000`) | `./start-local.sh --detached` / `--stop` |
| `./run-tests.sh` | Run correctness, concurrency, formal tests + Vite build | `./run-tests.sh` |
| `./run-workload.sh` | Run concurrent contention/idempotency/burst workload CLI | `./run-workload.sh --url https://floorops.amplify.app` |
| `./deploy-amplify.sh` | Run tests and deploy to Amplify (`preview` default) | `./deploy-amplify.sh --env production` |
| `./list-aws-resources.sh` | Inventory all FloorOps AWS resources | `./list-aws-resources.sh` |

Local Docker dev passcodes (used only when running locally; AWS `preview` and `production` environments use rotated Amplify Gen 3 secrets): `floorops-manager-2026` (`host`/`manager`), `floorops-ops-2026` (`ops`).

## Architecture Overview

```mermaid
flowchart LR
    Client["Guests, Vendors & Staff"] -->|"HTTPS / WAF"| Amplify["AWS Amplify Gen 3 (React SPA + Node.js /api)"]
    Amplify -->|"TransactWrite & CAS"| DDB["DynamoDB (floorops-tables, reservations, state + TTL)"]
    Amplify -->|"JSON Logs (7d)"| CW["CloudWatch Logs"]
    Local["Docker Compose (./start-local.sh)"] --> DDBLocal["DynamoDB Local Emulator"]
```

## Documentation & SBOM

- Architecture & Mermaid diagrams: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)
- Design & cost profile: [docs/DESIGN.md](docs/DESIGN.md)
- Security architecture & IAM: [docs/SECURITY.md](docs/SECURITY.md)
- Threat model (STRIDE): [docs/THREAT_MODEL.md](docs/THREAT_MODEL.md)
- Software Bill of Materials (CycloneDX): [sbom.cdx.json](sbom.cdx.json) (`npm run sbom`)
