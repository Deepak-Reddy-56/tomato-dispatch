# Security and repository hygiene

## Review scope

Review of the challenge repository on December 25, 2026, including the merged
source tree, lockfile, deployment configuration and available GitHub commit
diffs. This is a targeted code/configuration review and known-advisory check,
not an independent penetration test, container image scan or security
certification.

| Finding | Result / mitigation |
| --- | --- |
| Dependencies | The initial `npm audit --json` reported zero known npm advisories. All nine runtime and four development dependencies in that review had a use in the application/build/test workflow. The later dashboard adds one pinned development-only Playwright dependency for browser smoke tests; the production image still installs only runtime dependencies. Exact direct versions are now explicit and the lockfile is retained. |
| Runtime compatibility | Node 24 is the supported runtime; development-only Node typings are aligned to 24. No runtime dependency version changed during the review. The React application bundles build-only frontend dependencies and adds credential-backed login; see the [application identity and security boundaries](application.md#identity-and-sessions). |
| Registry and installation | All resolved lock entries use the public npm registry. Use `npm ci`; CI rejects high/critical known advisories. An audit cannot detect all malicious, unpublished or OS-level vulnerabilities. |
| Current Git tree | No committed live `.env`, SSH private keys, dependency folders, build output, private npm configuration or database dumps were identified. Keep `.env.example`, migrations, lockfile and sanitized benchmark evidence. |
| History | Checked returned diffs for 18 commits for sensitive file paths and common private-key/token patterns. No matching real credential was identified. Pattern checks and available diffs cannot prove that no secret ever existed in every branch, fork or unreachable object. |
| Configuration | Reject the known development JWT secret in production/evaluation, require independent non-public secrets in standard production, and keep the required public mock webhook secret confined to the isolated evaluation profile. |
| Privacy | No-store API/SSE responses; no-referrer and nosniff at Caddy; HTTPS/HSTS on the public VM. Support provider requests do not follow redirects. |
| Source/build hygiene | Git and Docker ignore local secrets and generated output; CI fails if ignored artifacts are tracked. |

Reproduce npm and tracked-file checks:

```sh
npm ci
npm ls --depth=0
npm audit --json
npm run audit:deps
git ls-files -ci --exclude-standard
```

The final command should print nothing; it checks tracked paths against the
ignore rules. Periodically review dependencies and Docker base/service image
patches. Major-version image and workflow tags remain mutable: refresh and
test updates deliberately; pin known digests/commit SHAs for environments
requiring byte-for-byte image/action reproducibility.

## Trust boundaries

- **Standard production:** `NODE_ENV=production`,
  `DEPLOYMENT_PROFILE=standard`, `ENABLE_EVAL_HOOKS=false`. Set separate random
  JWT and real-provider webhook secrets of at least 32 characters. Provision
  identities and expiring JWTs through a trusted external issuer; there is no
  public production signup/authentication endpoint. Store secrets outside Git.
- **Isolated evaluation:** the brief mandates an unauthenticated synthetic actor
  endpoint and the publicly known mock webhook secret. Anyone can create
  synthetic actors and simulate payments; no actual funds are processed.
  Never connect this profile to real customers, production data or a payment
  provider. Use independent random JWT/DB credentials, a dedicated database,
  and disable/delete the environment after evaluation. Actor tokens expire
  after one hour and contain only actor ID/role and token timing claims.
- HS256-only JWT verification and role/ownership checks protect orders,
  rider routes and tracking; production requires expiry and SSE stops sending
  snapshots once the token has expired. Parameterized PostgreSQL queries, input validation and transaction
  locks protect the application data path. Payment signature checks cover raw
  bytes, timestamp tolerance (five minutes), constant-time digest comparison,
  order total and event identity. An identical valid retry is acknowledged
  without double application; conflicting or stale events are rejected.
- Rate limits are fixed-window Redis limits on actor creation, rider pings and
  support requests. The public actor hook is still an abuse/fixture-growth
  surface. Behind Caddy, unauthenticated traffic currently shares the proxy IP
  limit by design; do not blindly trust client-supplied forwarded headers.
  A public production service needs infrastructure-level abuse controls, data
  lifecycle limits and connection quotas.
- Model mode is opt-in. The trusted configured HTTPS provider sees a bounded projection of task words and static tool schemas, never the original free-form question or retrieved business records. A dictionary is not a PII detector; avoid submitting personal details and review the provider's terms. Validate the single returned tool name against role-specific allowlists and require strictly empty arguments. Ignore provider prose. Explicit role/session/tenant checks and parameterized queries enforce isolation; phrase-based refusal is not itself a security boundary. Both assistants are read-only, with shared Redis quotas, fixed inference timeout and safe local fallback. No AI response may publish a promotion or change order state.

## Operations

Azure: expose TCP 80/443, restrict SSH to the administrator IP, leave API,
PostgreSQL and Redis ports closed. Keep the VM's private `.env.azure` at
permission 600. Never print the expanded Compose configuration: use
`docker compose ... config --quiet`. Keep test credentials, backup files
and private keys out of Docker build contexts as well as Git.

If a real credential is ever committed, revoke/rotate it immediately; deleting
a file or adding it to the ignore list does not invalidate exposed credentials
or erase Git history. Review backups, access controls, incident response,
external identity provisioning, real payment settlement/refunds, observability
and high availability before serving actual users.
