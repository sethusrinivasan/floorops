# FloorOps Architecture Diagrams

GitHub renders these Mermaid diagrams natively in Markdown view.

## 1. System Architecture (AWS Amplify + DynamoDB + Dual-Mode Local)

```mermaid
flowchart TB
    Public["Public Guests & Vendors"] -->|"HTTPS / View 2 (/) & /api/public/*"| Edge["Amplify Managed WAF & CDN"]
    Staff["Host / Manager / Ops"] -->|"HTTPS + HMAC Session / View 1 & Ops"| Edge

    Edge -->|"Static SPA (/assets, /index.html)"| Static["Vite React 19 SPA"]
    Edge -->|"Compute (/api/*)"| Api["Node.js Express (@aws-amplifygen3/adapter-nodejs)"]

    subgraph AppLayers["Layered Backend (server/)"]
        Api --> Routes["Routes (auth, public, restaurant, observability)"]
        Routes --> Auth["AuthService (RBAC & HMAC-SHA256)"]
        Routes --> Floor["FloorService (Best-Fit Packing & FSM)"]
        Routes --> Metrics["MetricsService (Four Golden Signals & Ring Logs)"]
        Floor --> Repo["Repository Layer (DynamoRepository / MemoryRepository)"]
    end

    Repo -->|"AWS Mode (IAM Least Privilege)"| DDB["Amazon DynamoDB (us-east-2, PAY_PER_REQUEST)"]
    Repo -->|"Local Docker Mode (DYNAMODB_ENDPOINT)"| DDBLocal["DynamoDB Local Emulator"]
    Metrics -->|"Structured JSON stdout"| CW["CloudWatch Logs (7-day retention)"]

    subgraph Tables["DynamoDB Tables (Tag: Application=FloorOps)"]
        DDB --> T1["floorops-tables (Floor Layout & Version)"]
        DDB --> T2["floorops-reservations (GSI: slot-index)"]
        DDB --> T3["floorops-state (Config, LOCK#, IDEMP#, TTL)"]
    end
```

## 2. Atomic Reservation, Concurrency Lock & Idempotency Flow

```mermaid
sequenceDiagram
    autonumber
    participant C as Guest / Vendor / Workload CLI
    participant R as FloorService
    participant D as DynamoDB (TransactWriteCommand)

    C->>R: POST /api/public/reservations (Idempotency-Key)
    R->>D: GetCommand IDEMP#key
    alt Idempotency key already exists
        D-->>R: Existing record + requestHash
        R-->>C: 200 OK (idempotentReplay: true) or 409 Mismatch
    else New request
        R->>D: listTables + query slot-index
        R->>R: Check slot capacity <= N & findBestFitTable
        R->>D: TransactWrite (Put Reservation, Put LOCK#date#slot#table, Put IDEMP#key)
        alt Transaction succeeds
            D-->>R: Committed
            R-->>C: 201 Created
        else ConditionalCheckFailed (Concurrent contention)
            D-->>R: TransactionCanceledException
            R-->>C: 409 Conflict (explicit table) or optimistic retry (auto-pack)
        end
    end
```

## 3. Table Finite State Machine

```mermaid
stateDiagram-v2
    [*] --> available
    available --> reserved: "Book / Hold"
    available --> occupied: "Seat Walk-In"
    available --> pending_cleanup: "Manual Hold"
    reserved --> occupied: "Seat Party"
    reserved --> available: "Cancel / Release"
    reserved --> pending_cleanup: "Close"
    occupied --> pending_cleanup: "Bus Table"
    occupied --> available: "Direct Release"
    pending_cleanup --> available: "Mark Clean"
```

## 4. CI/CD Deployment Pipeline (GitHub Actions + OIDC)

```mermaid
flowchart LR
    Dev["Push / PR to main"] --> Verify["Job: verify (npm ci, npm test, npm run build)"]
    Verify -->|"On push to main"| OIDC["GitHub OIDC Token (Immutable sub)"]
    OIDC -->|"AssumeRoleWithWebIdentity"| IAM["IAM Role: floorops-github-deploy"]
    IAM -->|"aws amplifygen3 deploy -e production"| Prod["Live: https://floorops.amplify.app"]
```
