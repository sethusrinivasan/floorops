# FloorOps Threat Model (STRIDE)

## Scope & Trust Boundaries

1. **External / Public Boundary:** Unauthenticated guests and external booking services hitting `GET /api/public/*` and `POST /api/public/*` over HTTPS.
2. **Staff / Ops Boundary:** Authenticated `host`, `manager`, and `ops` sessions accessing `/api/restaurant/*` and `/api/observability/*`.
3. **Cloud Control & Data Plane:** Amplify Gen 3 Node.js compute calling Amazon DynamoDB (`us-east-2`), and GitHub Actions deploying via OIDC.

## Threat Matrix

| Category | Threat | Control / Mitigation | Residual Risk / Follow-up |
|---|---|---|---|
| **Spoofing** | Forged staff/ops session cookie or bearer token | HMAC-SHA256 signed payload verified via `crypto.timingSafeEqual` using runtime secret `FLOOROPS_AUTH_SECRET`; `HttpOnly`, `SameSite=Lax`, `Secure` | Rotate initial passcodes via `aws amplifygen3 var set --secret` before external launch |
| **Spoofing** | Unauthorized GitHub workflow assuming deploy role | IAM trust policy pins `aud=sts.amazonaws.com` and immutable `sub` for `sethusrinivasan/floorops` `main` branch only | Restrict PRs from forks (`pull_request` job runs tests only, never deploys) |
| **Tampering** | Race condition causing double-booked table or capacity overflow | DynamoDB `TransactWriteCommand` conditional `LOCK#` per `(date, timeslot, tableId)` + `version` CAS + capacity check (`bookedSeats + size <= N`) | Reconfiguring `N`/`M` during active bookings checks busy floor tables; slot-level bookings remain bounded by `N` |
| **Tampering** | Duplicate booking via client/network retry | Atomic `IDEMP#<key>` check + SHA-256 request hash verification (`409` on payload mismatch) | TTL expires idempotency keys after 7 days |
| **Repudiation** | Disputed bookings, cancellations, or table state changes | Structured JSON logs with `requestId`, `reservationId`, `tableId`, timestamps streamed to CloudWatch (`7-day` retention) | Export to S3 if >7-day compliance audit trail is needed |
| **Info Disclosure** | Public user accessing staff floor view, ops metrics, or runtime secrets | `requireRole` middleware enforces `401`/`403`; secrets injected server-side only; `.amplifyignore` strips tests/docs/SBOM | Demo passcodes in local docs should be rotated in AWS environments |
| **Denial of Service** | Bot flood / booking exhaustion / runaway AWS bill | Amplify managed WAF ("Secured by default"); `1mb` JSON body limit; DynamoDB `PAY_PER_REQUEST` + TTL + 7-day log retention | Public booking endpoint is intentionally open; add per-IP rate limiting or CAPTCHA if abused |
| **Elevation of Privilege** | Compromised app compute pivoting to other AWS services | Environment roles (`floorops-*-amplify`) scoped exclusively to `floorops-*` DynamoDB tables and FloorOps CloudWatch/cache ARNs | Delete unused auto-generated `Amplify-floorops-*-role-*` roles after approval |
