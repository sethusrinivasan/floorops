# FloorOps OWASP Threat Model

Structured per the **OWASP Threat Modeling** methodology (System & Trust Boundaries, Threat Identification via STRIDE + OWASP Top 10 / OWASP API Security Top 10, Risk Rating, and Prioritized Mitigations).

## 1. Trust Boundaries & Data Flow

```mermaid
flowchart LR
    Guest["Public Guest / Vendor (TB1: Untrusted)"] -->|"HTTPS /api/public/*"| Edge["Amplify WAF & CDN (TB2: Edge)"]
    Staff["Host / Manager / Ops (TB1: Authenticated)"] -->|"HTTPS + HMAC Cookie/Bearer"| Edge
    Edge -->|"Compute /api/*"| App["Express API & Services (TB3: Compute)"]
    App -->|"IAM Role (FULL mode)"| DDB["DynamoDB Tables (TB4: Data)"]
    CI["GitHub Actions OIDC (TB5: CI/CD)"] -->|"AssumeRoleWithWebIdentity"| Deploy["Amplify Production Deploy"]
```

- **TB1 -> TB2 (Internet to Edge):** Unauthenticated guests and external partners can access `/`, `/api/public/availability`, and `/api/public/reservations*`.
- **TB2 -> TB3 (Edge to Compute):** Express middleware (`authService.attachUser`, `authService.requireRole`) separates `public`, `host`, `manager`, and `ops`.
- **TB3 -> TB4 (Compute to DynamoDB):** Environment IAM roles (`floorops-*-amplify`) execute `TransactWriteCommand` and conditional updates against `floorops-*` tables.
- **TB5 (CI/CD to AWS):** GitHub Actions on `main` assumes `floorops-github-deploy` via OIDC (`token.actions.githubusercontent.com`).

## 2. Prioritized Critical & High Findings (Tracked in GitHub Issues)

| Priority | Severity | Issue | OWASP Mapping | Threat & Affected Surface |
|---|---|---|---|---|
| **P0** | **Critical** | [#1](https://github.com/sethusrinivasan/floorops/issues/1) | A07:2021 / API2:2023 | Shared `host`/`manager` passcode in `authService.js`, hardcoded fallback secrets in `env.js`, active initial passcodes, and no token revocation |
| **P0** | **Critical** | [#2](https://github.com/sethusrinivasan/floorops/issues/2) | API4:2023 / A07:2021 | Missing rate limiting on `/api/auth/login` (passcode brute-force) and `/api/public/reservations` (table inventory DoS & DynamoDB WCU cost amplification) |
| **P1** | **High** | [#3](https://github.com/sethusrinivasan/floorops/issues/3) | API1:2023 / A01:2021 | Broken Object Level Authorization (BOLA) & unauthenticated guest PII (`guestContact`) read/cancel on `/api/public/reservations/:reservationId` |
| **P1** | **High** | [#4](https://github.com/sethusrinivasan/floorops/issues/4) | A05:2021 | Shared `floorops_dynamodb` tables across `preview` and `production` environments allowing preview traffic to mutate production data |
| **P1** | **High** | [#5](https://github.com/sethusrinivasan/floorops/issues/5) | A05:2021 | Two unused `PowerUserAccess` IAM roles (`Amplify-floorops-*-role-*`) left in account `596090776030` |
| **P1** | **High** | [#6](https://github.com/sethusrinivasan/floorops/issues/6) | A05:2021 / A01:2021 | Missing `Content-Security-Policy`, `X-Frame-Options`, `Referrer-Policy` headers and explicit `Origin` CSRF validation on cookie-authenticated writes |

## 3. Medium & Low Findings Catalog

| Severity | OWASP Mapping | Finding & Current Control | Planned Hardening |
|---|---|---|---|
| **Medium** | API4:2023 | `listAllReservations` and `listTables` perform full DynamoDB `Scan` on `/api/restaurant/floor` | Add a date-partitioned GSI (`date-index`) on `floorops-reservations` and query by `date` instead of scanning |
| **Medium** | A09:2021 | In-memory `MetricsService` ring logs are per-compute-instance; query paths appear in logs | Keep PII out of URLs; rely on CloudWatch Logs (`7-day` retention) for aggregated audit trail |
| **Low** | A08:2021 | GitHub Actions workflow uses major tag pins (`actions/checkout@v4`) | Pin third-party GitHub Actions to immutable commit SHAs |
| **Low** | A04:2021 | Concurrency/idempotency invariants verified in unit & model tests | Keep `npm test` + `npm run sbom` gated in CI on all PRs and `main` pushes |

## 4. Implemented Baseline Controls

- Atomic slot locking (`LOCK#<date>#<slot>#<tableId>`) and idempotency hashing (`IDEMP#<key>`) via DynamoDB `TransactWriteCommand`.
- Constant-time HMAC-SHA256 verification (`crypto.timingSafeEqual`) and `HttpOnly; SameSite=Lax; Secure` session cookies.
- Least-privilege `floorops-preview-amplify` / `floorops-production-amplify` IAM roles and immutable-subject GitHub OIDC (`floorops-github-deploy`).
- DynamoDB `PAY_PER_REQUEST` with TTL on `floorops-state` and 7-day CloudWatch log retention.
