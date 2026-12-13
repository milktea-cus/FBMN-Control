# LOT 07 first FBMN-Order catalog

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
