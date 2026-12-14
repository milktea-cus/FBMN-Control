# LOT 07 first FBMN-Order catalog

> **Retired Order write path — 14 December 2026.** Order independent production rollout succeeded in [Order run 49185018644](https://github.com/milktea-cus/FBMN-Order/actions/runs/49185018644), source `acc4311a2340ca87a95b82cfd1a80444c202436e`, version `cpv_fk9381kr4f5dgas5l2czgrhz`, current schema. Order owns its deployment, backup, migration and catalog commands on [Order issue #2](https://github.com/milktea-cus/FBMN-Order/issues/2). Do not execute historical Control-side Order write commands below. Retained code, tests and receipts are historical evidence. The Control-only `/rollout fbmn control CONTROL_MAIN_SHA` command is unchanged.

Owner explicitly approved importing the 72 confirmed carton rows immediately,
overriding the source table's 2027-01-01 effective date for this initial
catalog. Private payload effective date is 2026-12-13; price source remains
the 2027 table. No NET/discount data, no new app, no migration, no APK.
15 unresolved source rows and images remain separate.

Use the existing Control protected environment and its existing
FBMN_TURSO_PLATFORM_TOKEN. No token copying, new Turso credential or Order
secret is needed. Reuse the exact merged Order PR #45 importer at
443dbef6e3ecb94398e682420123450f355f3046. Exact owner command on Control PR #1:

`/catalog fbmn order <exact-control-main-sha> 443dbef6e3ecb94398e682420123450f355f3046 cb8e437f3c2414a81db5fbc792b64eefbf96836e6a925ae47b7a7927e5040c6e`

The temporary private input Worker at fbmn-catalog-input is the previously
planned delivery mechanism, now pinned to the canonical Control workflow,
exact main SHA, run ID, expiry and SHA-256 of encoded private payload. Actual
catalog rows are not committed. The job checks both mains and the approved
digest, uses the existing importer and verifies a provider recovery copy
before the create-only transaction. Recovery copy is not a new production
database; retain for recovery, never restore over unrelated live orders.
Disable temporary input after use. Existing protected production runner trust
boundary remains unchanged. No automatic runtime deployment.

## Execution and recovery

1. Verify both reviewed main revisions and CI. Prepare the temporary Worker
   from the merged Control `infra/order-catalog-input` modules. Bind the exact
   gzip+base64 payload privately as `FBMN_CATALOG_PAYLOAD` (never Git/logs).
   The command hashes uncompressed JSON; the Worker hashes the exact encoded
   text, whose SHA-256 is `6454e250c1b466718f53ca2a8d0f6179eb2d13d20f8c956f08f96e3beb7dbc9b`.
2. Dispatch the exact command above. Verify the actual run ID, actor, source
   SHA and workflow. Set `FBMN_CATALOG_INPUT_POLICY` privately with schema 1,
   environment fbmn-instance-production, repository {fullName:
   "milktea-cus/FBMN-Control", id:1489891113, ownerId:301684921,
   releaseActorId:301684921}, sourceSha (exact Control main), authorizedRunId
   (exact decimal run ID string), encodedSha256 (as above), and expiresAt
   (Unix seconds, at most one hour ahead). Confirm the binding names and
   verify an unauthenticated payload request is denied. Do not test by
   publicly exposing or logging the payload. The authorized job polls for
   up to two minutes, including transient timeout retries. Refresh the
   trusted GitHub JWKS snapshot if needed; never accept an unsigned token.
3. The separate preparation job installs and tests the pinned Order dependencies
   without OIDC, environment secrets or catalog data. The protected coordinator
   job verifies the exact-run dependency archive digest before using it.
   The Control coordinator retains the existing platform token. The reviewed
   Order code runs in an isolated child environment with only a one-hour JWT
   scoped to the exact database and phase, no platform or GitHub/OIDC token.
   The protected runner remains the trust boundary, not a sandbox against
   arbitrary runner compromise. The shared production concurrency group
   uses GitHub's bounded FIFO queue (queue: max); no pending job replacement.
4. Verify the receipt and recovery copy name in Actions. If a run stops after
   its transaction, inspect that run's backup log and DB result before
   retrying. A new exact command first verifies the live catalog with a
   read-only DB token; a complete exact match returns without minting a
   writable token or creating another backup. It does not claim the earlier
   run's backup receipt. Do not restore over unrelated orders. Remove the
   temporary input Worker after use.
