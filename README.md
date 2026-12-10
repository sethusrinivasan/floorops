# FloorOps - Restaurant Management Platform

FloorOps is a full-stack restaurant run-of-show, occupancy packing, and reservation management platform built with **Node.js (Express)**, **React (Vite)**, and **Amazon DynamoDB**, supporting dual-mode execution:
- **Local Docker + DynamoDB Local emulator**
- **AWS Amplify Gen 3 (Free / Basic tier)** with `@aws-amplifygen3/adapter-nodejs` and least-privilege IAM roles.

## Architecture

- `server/config/env.js`: Environment configuration for local emulator vs AWS runtime.
- `server/db/client.js`: AWS SDK v3 DynamoDB & DocumentClient initialization and local table bootstrapping with `Application=FloorOps` tags.
- `server/db/repository.js`: Transactional DynamoDB (`TransactWriteCommand`) and optimistic-concurrency (`version`) persistence layer (`DynamoRepository` and `MemoryRepository`).
- `server/services/floorService.js`: Capacity (`N=200`) & table count (`M=20`) generator, best-fit occupancy packing, finite-state-machine transitions (`available`, `reserved`, `occupied`, `pending_cleanup`), atomic slot locking, and idempotent booking/cancellation.
- `server/services/authService.js`: HMAC-SHA256 signed session cookie and Bearer token RBAC (`public`, `host`, `manager`, `ops`).
- `server/services/metricsService.js`: Google SRE Four Golden Signals (`Latency`, `Traffic`, `Errors`, `Saturation`) and structured live debug logs.
- `src/`: Responsive React SPA with three views:
  1. **Reservation View** (Public): Published availability, timeslots, capacity, booking with idempotency keys, and cancellation.
  2. **Restaurant View** (Staff: `host`, `manager`, `ops`): Color-coded floor layout, best-fit occupancy packing advisor, live `N`/`M` configuration, and run-of-show table/reservation controls.
  3. **Observability Console** (`ops`): Four Golden Signals dashboard, per-route breakdown, and live debug log tail.
- `cli/workload.js`: Simulated client workload CLI for testing concurrent reservations, slot contention, idempotent retries, and parallel cancellations locally or against AWS Amplify.

## Local Development (Docker + DynamoDB Local)

```bash
./start-local.sh            # foreground (http://localhost:3000)
./start-local.sh --detached # background + health check
./start-local.sh --stop     # tear down containers
```

Open `http://localhost:3000`.

Default local passcodes (overridden via Amplify Gen 3 secrets in AWS):
- `host` / `manager`: `floorops-manager-2026`
- `ops`: `floorops-ops-2026`

## Testing & Synthetic Workload

Run unit, correctness, concurrency, and formal verification tests:

```bash
./run-tests.sh
```

Run simulated concurrent workload against local or deployed server:

```bash
./run-workload.sh --url http://localhost:3000 --concurrency 12 --contenders 6
./run-workload.sh --url https://floorops.amplify.app --rounds 3 --interval 2
```

## Deploying to AWS Amplify

```bash
./deploy-amplify.sh                  # test + deploy to preview
./deploy-amplify.sh --env production # test + confirm + deploy to production
./list-aws-resources.sh              # list all AWS resources created for FloorOps
```

## Published External Vendor / Partner API

- `GET /api/public/availability?date=YYYY-MM-DD&partySize=4`
- `POST /api/public/reservations` (supports `Idempotency-Key` header)
- `GET /api/public/reservations/:reservationId`
- `POST /api/public/reservations/:reservationId/cancel`
