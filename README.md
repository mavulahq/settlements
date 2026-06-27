# fpay

`fpay` is the payment adapter module for Fluxo by getfluxo.io.

This repository is named `fpay-adapter` on GitHub, but its package identity and
monorepo path are intentionally the original module name:

- package: `@getfluxo/fpay`
- monorepo path: `packages/fpay`
- remote repository: `git@github.com:getfluxo-io/fpay-adapter.git`

## Purpose

`fpay` contains provider-facing payment adapter contracts and implementation
foundations for local payment rails. The module must preserve financial
integrity, idempotency, tenant isolation, auditability and reconciliation.

Initial adapter work should stay small and reviewed. No payment-provider
credentials, customer data, production transaction data or confidential
integration material should be committed.

## Development

```bash
pnpm install
pnpm build
pnpm test
```

Inside the `getfluxo` monorepo, use:

```bash
pnpm --filter @getfluxo/fpay build
pnpm --filter @getfluxo/fpay test
```

## Contribution Policy

All contributions must be reviewed through Pull Requests.

Rui Manjate (`Debian10010`) has triage access to support issue and Pull Request
coordination without direct push permissions. He must not push directly to this
repository or to the `getfluxo` monorepo.

Every new implementation must follow this flow:

1. Read and follow the canonical governance documents in `gettalk`.
2. Open or reference a canonical Discussion before implementation starts.
3. Use the organization Pull Request template auto-loaded from
   `getfluxo-io/.github`, aligned with the canonical governance in `gettalk`.
4. Link the Discussion or RFC in the Pull Request.
5. Request EstandarMustaq or authorized admin review.
6. Merge only after review approval and passing checks.

Direct commits to `main` are policy violations. Because private branch
protection is not available on the current GitHub plan, this repository relies
on collaborator discipline, Discussion-first governance, review process,
CODEOWNERS visibility, and maintainer oversight until server-side enforcement
is available.
