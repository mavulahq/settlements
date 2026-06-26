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

Rui Manjate (`Debian10010`) has write access to support branch-based
contribution work in this repository. He must not push directly to `main` or to
the `getfluxo` monorepo.

Every contribution must follow this flow:

1. Create a feature branch in `fpay-adapter`.
2. Open a Pull Request targeting `main`.
3. Request Codex Connector review.
4. Request EstandarMustaq or authorized admin review.
5. Merge only after review approval and passing checks.

Direct commits to `main` are policy violations. Because private branch
protection is not available on the current GitHub plan, this repository relies
on collaborator discipline, review process, CODEOWNERS visibility, and
maintainer oversight until server-side enforcement is available.
