# FloorOps Design Document

## 1. Layered Architecture

- **Presentation (`src/`):** React 19 + Vite SPA packaged via `@aws-amplifygen3/adapter-nodejs` (`--route /api --static-dir dist`) with explicit SPA route rewrites in `amplify.jsonc`.
- **API (`server/routes/`):** Express routers separated by trust boundary (`publicRoutes`, `restaurantRoutes`, `observabilityRoutes`, `authRoutes`).
- **Domain (`server/services/`):**
  - `FloorService`: Floor generation (`N=200` seats across `M=20` tables by default), best-fit bin packing (`findBestFitTable`), finite-state-machine table transitions, and capacity reconfiguration.
  - `AuthService`: Stateless HMAC-SHA256 signed cookie/Bearer RBAC (`public`, `host`, `manager`, `ops`).
  - `MetricsService`: Google SRE Four Golden Signals (`Latency`, `Traffic`, `Errors`, `Saturation`) and a 500-entry structured log ring buffer (also logged to stdout for CloudWatch).
- **Persistence (`server/db/`):** `DynamoRepository` (AWS SDK v3 `DynamoDBDocumentClient`) and `MemoryRepository` (identical CAS/transactional semantics for hermetic CI tests).

## 2. DynamoDB Data Model & Concurrency Safety

All tables are tagged `Application=FloorOps` in `us-east-2`:

| Table | Key / Index | Purpose |
|---|---|---|
| `floorops-tables` | `PK: tableId` | Physical floor status (`available`, `reserved`, `occupied`, `pending_cleanup`), capacity, current guests, `version` |
| `floorops-reservations` | `PK: reservationId`, `GSI: slot-index (slotKey)` | Bookings (`confirmed`, `seated`, `cancelled`, `completed`) and slot occupancy lookup |
| `floorops-state` | `PK: pk` (TTL on `ttl`) | Restaurant config (`CONFIG#RESTAURANT`), atomic slot locks (`LOCK#<date>#<slot>#<tableId>`), idempotency keys (`IDEMP#<key>`) |

- **Zero Double-Booking:** `createReservationTx` uses `TransactWriteCommand` with a conditional `Put` on `LOCK#<date>#<slot>#<tableId>` (`attribute_not_exists(pk) OR status = 'released'`). Explicit table contention returns HTTP `409`; auto-packed requests perform bounded optimistic retries onto the next best-fit table.
- **Idempotency:** `IDEMP#<key>` records are written inside the same DynamoDB transaction (`attribute_not_exists(pk)`), storing a SHA-256 request hash (`409 IDEMPOTENCY_MISMATCH` on payload mismatch, `200` replay on identical retry).
- **Optimistic Locking:** Config updates and table status transitions assert `version = :expectedVer`.

## 3. Cost-Optimal & Frugal Cloud Configuration

- **Compute & Hosting:** AWS Amplify Gen 3 Basic (Free) tier with `@aws-amplifygen3/adapter-nodejs`; no dedicated Amplify Postgres RDS/backend instance (avoiding idle DB compute costs).
- **DynamoDB:** `PAY_PER_REQUEST` billing (`$0` when idle), no unused GSIs, PITR disabled, and DynamoDB TTL enabled on `floorops-state` (`ttl` attribute: 7 days for `IDEMP#*`, 30 days for released `LOCK#*`) to purge expired state at `$0` cost.
- **CloudWatch Logs & WAF:** 7-day retention on all 4 log groups (`/aws/amplifygen3/floorops/build`, `preview/runtime-logs.local`, `production/runtime-logs.local`, `production/access-logs` at 5% sampling, S3 access logs disabled); uses Amplify's free managed "Secured by default" firewall rather than a paid custom Web ACL.
