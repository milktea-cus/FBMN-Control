# LOT 06D Customer Relay and generated-config acceptance

Companion to `lot06d-onboarding-and-recovery.md` and FBMN-Order issue #2. No production unlock, preview, live database migration or release is authorized by this document.

## New NPP checklist: public configuration once, scoped secrets separately

Enter the independently verified public infrastructure inventory once in Control, then export the two locked files. `integration/onboarding-contract.test.cjs` passes both generated NPP fixtures through the actual pinned Order Python complete-manifest validator and compiled runtime validators. The profile cannot manufacture an expected target, trusted credential destination, production enablement, build identity or credential.

The existing onboarding `secretInputs` list now includes `FBMN_CUSTOMER_RELAY_TOKEN` in addition to the NPP Turso token and Connector wrapping/enrollment inputs. This is one fresh 32-byte base64url credential for exactly one NPP. Put only its SHA-256 in Relay scope configuration under that NPP ID. Never reuse a Connector key, DB token, platform FCM service-account key or another NPP credential. The Relay wrapping key and shared Customer Firebase credential stay on the independent Relay service, not on an NPP and not in Registry metadata/exports.

`protectedPublicInputs` names the existing Control origin pin and the separate `FBMN_CUSTOMER_RELAY_ORIGIN`. These URLs are not secrets, but must be supplied by independently verified platform deployment policy, not established by the same unchecked profile. Public target metadata remains in the generated files; this trust boundary is not a request to re-enter every public URL manually. Provider provisioning and protected-input injection belong to LOT 06E. The generated files do not create those resources or lift release locks.

## Real local/CI evidence

The pinned cross-repository job builds both implementations and runs:

- The actual Order Connector against actual Control/Resolver HTTP and independent Registry/NPP A/NPP B local databases. Existing lifecycle, Owner, credential, replay, offline, pause/resume, route and restart cases remain.
- The actual generated profile/manifest readers described above.
- Actual Order Customer authentication/routes/outbox against actual Relay HTTP and a separate Relay database, with two independently migrated NPP databases. The test uses identical Customer row IDs in A and B to expose namespace mistakes. It exercises signed status, FCM-only one-use nonce, lost committed registration reply, renewal propagation, opaque local installation references, token rotation, replay and wrong-scope credential rejection, stale logout, offline cleanup, disabled users, independent push lanes, old-epoch cancellation and database-client restart.

The pause test queues an otherwise eligible notification before PAUSE, confirms its delivery remains PENDING with zero attempts and no outbound Relay request, then RESUME sends that exact row using the same clock. A zero-work queue alone is not evidence of a working pause control.

Order Flutter tests cover renewal, registration recovery, nonce waits, logout races, immutable NPP transport and route/session/cache behavior. Normal Android flavor builds execute native JVM signature/canonicalization and NPP/revision checks. Isolated offline QA artifacts deliberately remove Firebase/native networking and must retain their permission restrictions; they are not push acceptance artifacts.

## Explicit remaining production/device evidence

The CI identity-provider responses and FCM sender are fixtures. HTTP/protocol handlers, signature checks, local migrations, database records and outboxes are real. This does not prove external Neon/FCM delivery, Android Keystore behavior on hardware, a full OS/process restart, a production backup/restore drill or provider IAM isolation.

LOT 06E must verify the independent providers and least-privilege credentials, protected database backups and restore evidence, shared Customer FCM nonce delivery on the actual device, offline logout/switch, token rotation, cold restart, Admin/Control APK signing and updater behavior before activation. Do not publish a debug APK as a release or treat Registry metadata export as a live database backup. Record exact tested Order/Control SHAs and workflow links in issue #2; advance the immutable Order pin after the paired implementation is merged.
