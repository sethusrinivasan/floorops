# FloorOps Security Architecture

## 1. Authentication & Role-Based Access Control (RBAC)

- **Public surface (`/`):** Reservation availability (`GET /api/public/availability`), idempotent booking, and reservation cancellation require no login.
- **Staff & Ops surfaces:** Protected server-side by `AuthService.requireRole(...)` using HMAC-SHA256 signed tokens (`HttpOnly; SameSite=Lax; Secure` in production, or `Bearer` header for CLI):
  - `host`: Floor layout, table state transitions, seating/cancelling reservations.
  - `manager`: All `host` actions plus reconfiguring `N` capacity and `M` tables.
  - `ops`: Full access including Observability Console (`/api/observability/*`).
- Constant-time comparison (`crypto.timingSafeEqual`) is used for passcode and HMAC signature verification.

## 2. Secrets & Configuration Hygiene

- Runtime secrets (`FLOOROPS_AUTH_SECRET`, `FLOOROPS_MANAGER_PASSCODE`, `FLOOROPS_OPS_PASSCODE`) are stored as Amplify Gen 3 secrets (`aws amplifygen3 var set ... --secret`) and never committed to source or `amplify.jsonc`.
- `.amplifyignore` excludes tests, scripts, docs, Dockerfiles, and SBOM files from deployment bundles; `.gitignore` excludes `.env*` and `.secrets/`.

## 3. Least-Privilege AWS IAM & CI/CD

- **Amplify Runtime Roles:** `floorops-preview-amplify` and `floorops-production-amplify` trust only `amplifygen3.amazonaws.com` scoped via `aws:SourceAccount` and `aws:SourceArn` to each environment, with DynamoDB permissions restricted strictly to `floorops-tables`, `floorops-reservations` (+ `/index/*`), and `floorops-state`, plus each environment's CloudWatch log group and cache invalidation ARN.
- **GitHub Actions OIDC:** `floorops-github-deploy` uses `sts:AssumeRoleWithWebIdentity` (`token.actions.githubusercontent.com`) locked to the immutable subject claim `repo:sethusrinivasan@3907049/floorops@1490672854:ref:refs/heads/main` — no long-lived AWS access keys in GitHub secrets.
- **Transport & Edge:** Enforced HTTPS with Amplify-managed certificates and default managed AWS WAF ("Secured by default").
- **Note on Unused Roles:** `aws amplifygen3 create` auto-created `Amplify-floorops-preview-role-e4207acc` and `Amplify-floorops-production-role-de45e8e2`; neither environment references them (`env get` confirms `floorops-*-amplify`), and they can be deleted with user approval.

## 4. Supply Chain (SBOM)

- Dependency inventory is captured in [sbom.cdx.json](../sbom.cdx.json) (CycloneDX JSON via `npm run sbom`), verified in CI via `npm ci` + `npm test`.
