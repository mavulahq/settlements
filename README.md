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

Rui Manjate (`Debian10010`) has read-only repository access. He must not push
directly to this repository or to the `getfluxo` monorepo. Contributions from
external collaborators must be reviewed by Codex Connector and approved by
EstandarMustaq or an authorized admin before merge.
