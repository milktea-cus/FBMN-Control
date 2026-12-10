# LOT 06E: independent production preparation

Source of truth: milktea-cus/FBMN-Order issue #2. LOT06D main evidence: Order 73d3ba5421c5059d2d53bc8ee269aa32fe2da7d8; Control 607bc8ae784616eddc245deba998bf9e62ed1a9f. This first LOT06E slice provisions independent authentication and adds read-only provider inspection. It does not unlock or deploy production.

## Live authentication record (10 December 2026)

A new Neon project `FBMN-Control-Auth` was created in `aws-ap-southeast-1`, project `dawn-boat-73235888`, production branch `br-wild-snow-biovvsyf`, database `neondb`. The database had no application tables before Better Auth provisioning. Its provider endpoint is `https://ep-mute-wave-bi3kijy9.neonauth.c-5.ap-southeast-1.aws.neon.tech/neondb/auth`.

Email/password is enabled with signup disabled, email verification required by OTP, no automatic sign-in after verification, verification on sign-in, and sessions revoked on password reset. Localhost is disabled. The default shared Google OAuth provider was removed; Control does not use development OAuth credentials. Application name is FBMN Control. No Super Admin identity, password, or application role has been invented or seeded. Trusted origins remain empty until the actual Control origin is verified. Shared Neon email delivery is still configured; no mail send or device login is claimed.

This Neon database is for authentication only. Registry stays in its independent Turso database. Neither NPP business data nor credentials are copied into Neon or Control metadata.

## Inspect before wiring deployment

Run `FBMN provider inventory (read only)` from main after PR CI/review/merge/main CI. It exchanges the canonical repository's GitHub OIDC token with Prisma's documented endpoint, checks workspace `www1zvqhcflbnjgrtfvr7yrz`, then uses an isolated pinned Prisma 8 platform CLI for list-only commands. The application remains on its locked Prisma 6 ORM. Only projects named exactly `fbmn-order` and `fbmn-control` are inspected; Control's existing project ID must be `efbzvt9xba8c7om7od49smet`. It reports public project/branch/service identity and variable names by production/preview role, never variable values. Reading preview variable names does not create or deploy a preview.

The OIDC exchange contract follows prisma/cloud-deploy-action `6abc07c0c99cd6b10c36178a683653b17a6269c9`, credentials.mjs. Official CLI references: https://www.prisma.io/docs/compute/getting-started and https://www.prisma.io/docs/guides/compute/deploy-existing-app . No long-lived Prisma token is requested. Authentication refusal, unknown output shape or incomplete queries fail visibly rather than masquerading as a successful deployment. The CLI's raw stdout/stderr and provider error bodies are not logged.

The existing `prisma-deploy` workflow and `src/index.ts` remain locked/unmodified by this slice. They must not be dispatched as a substitute for inventory. There is no new database migration, cloud preview, service activation, APK upload or Firebase sender in this inspection.

## Remaining LOT06E work

Use live inventory to establish the exact Control, Resolver and Relay origins/service identities and role-specific credential injection. Resolver must not receive a DB token or Firebase credential. Relay must have a separate DB/token/wrapping key and Customer-only Firebase credential; Control API must not receive either. Keep canonical DATABASE_URL and the user's existing Turso token names; do not ask for duplicate DB URLs.

Inspect and back up the exact Turso targets before any risky data change; rehearse the reviewed schemas and recovery without touching production data. Verify provider secret scope, readiness receipts and startup contract before lifting the existing production lock. Connect shared Customer Firebase only to Relay; Admin Firebase only to that NPP's backend. Do not reuse Tan Do resources.

Control's Android signer, private release bucket binding, release Worker/updater, Super Admin verified identity, actual provider email/device login, FCM delivery, offline switch/restart and initial NPP pairing still require acceptance. A green inspection is not any of those acceptance results. Record completed operations and precise blockers in issue #2.

## Prisma 8 identity and inventory formats

The live run 48488202799 stops at workspace equality, after successful OIDC exchange, before CLI listing. Pinned Prisma CLI source at commit 0cdd743a3abc9f5999dd8f99965068494776036a documents bare versus `wksp_`-prefixed workspace IDs in packages/cli/src/lib/workspace-id.ts; accept exactly those equivalent forms, never a different workspace. Missing and invalid IDs have separate redacted diagnostics. The same upstream project presenter emits noun/label/id list items, project API fixtures use `proj_` IDs, and service list exposes `liveUrl`; the inspection now consumes those verified shapes. Control must still match the pinned ID after stripping only the documented project prefix. No provider response/token is logged. This is a source-confirmed compatibility correction; the exact live response and successful readback remain unverified until the next run.

The subsequent live run 48489471882 passed OIDC/workspace validation and the CLI process but failed the old top-level JSON success check. Prisma CLI 8's pinned `cli-engine/tests/piped-output.test.ts`, `src/events.ts` and `src/execution/settlement.ts` specify NDJSON frames and a terminal `kind: result` / `envelope.ok` / `envelope.result`. The `output/patterns.ts` serializer maps project labels to wire `name`; the env presenter returns both display items and exact `variables` metadata. Parse the terminal envelope strictly, reject duplicate/malformed/error frames, discard progress/diagnostics and use the exact list fields. Only a subsequent live readback establishes provider inventory. No raw response values are emitted.

## Prepare production API service identities (no deployment)

After exact main CI is green, the canonical owner may post `/prepare fbmn api-service <exact main SHA>` as a standalone issue/PR comment in the relevant repo (Order: open master Issue #2). The separate guarded workflow uses the already verified repository OIDC exchange and pinned Prisma 8 CLI. It checks exact project and live inventory branch IDs (main, production), refuses unexpected or already live services, creates only the project-named API service in ap-southeast-1 if absent, and reads it back. Existing matching empty service is a no-op. No branch/project creation is requested; an unlisted/mismatched main fails before service create. If a mutation result is ambiguous, inspect provider state before retry. The official pinned CLI source `packages/cli/src/commands/service/create.ts` and tests at 0cdd743a3abc9f5999dd8f99965068494776036a describe service registration ahead of the first deployment, with null live URL/version. It does not run the application, touch Turso or create a preview. Resolver/Relay role isolation is not satisfied by a shared project environment; do not provision those services until their separate credential boundary is established. No deploy flag is lifted. Prisma env list is write-only for values; do not extract runtime secrets. The actual Turso schema and backup are still unverified.
