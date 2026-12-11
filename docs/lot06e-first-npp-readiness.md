# LOT 06E: homepage polish and first NPP preparation

Approved scope: FBMN-Order issue #2, 11 December 2026. Search and one status dropdown share a 70/30 row on ordinary phones; accessibility/narrow layouts may stack. Keep the existing ALL/ONLINE/OFFLINE/UNPAIRED/PAUSED server filters, server pagination and mutation authorization. The homepage distinguishes connection from actual access, and stale/offline observations are not shown as current state. Owner and heartbeat come from the existing list response; routing code remains on the detail screen because list does not return routes. No extra detail requests per card, invented route codes or derived global counters.

## Release scope

Control 0.1.1 (versionCode 2) contains the approved UI improvement and uses the existing vn.fbmn.control signer and encrypted R2 backups. PR #22 fixes the public download Worker independently of APK signing. Complete exact-head PR CI/reviews, merge, exact-main CI and production release checks. Do not create another signing identity, change wrapping secrets, bootstrap again, publish a debug APK or reuse versionCode 1. The owner downloaded 0.1.0 manually and deferred device updater acceptance until this next useful release. Publication alone does not prove device installation/OTP/update acceptance.

## First real NPP: fbmn-order

Reuse the existing repository, backend and database, not a clone. Source inventory checked from Order config/instance.json (blob 2d0312c8ada3804de9b9618da13559e84a35c5ae):

| Field | Existing value / status |
| --- | --- |
| Instance | fbmn-order / FBMN Order |
| Repository | milktea-cus/FBMN-Order; repo ID 1487165614; owner/release actor 301684921; release issue 2 |
| Prisma | Project ljz0slruw02mndemnp92loz2; service cps_mzp3zeom4lzm4lze5j4c71y3 |
| Database | libsql://fbmn-order-milktea.aws-ap-southeast-1.turso.io |
| Neon issuer | https://ep-tiny-boat-bi1044kr.neonauth.c-5.ap-southeast-1.aws.neon.tech/neondb/auth |
| Cloudflare | Account e29ec156139b3750d875a9c45ed477ec; Pages fbmn-order; image bucket fbmn-order-images; Admin bucket fbmn-order-admin-releases |
| Admin identity | vn.fbmn.sales; signer not yet populated in manifest |
| Firebase Admin | Manifest declares fbmn-sales and 1:608086822197:android:ac7c19e6dd93bbe0dfd07c; declaration is not a live credential/FCM verification |
| Current locks | productionEnabled=false; connector.enabled=false; connector.origin=null |
| Manifest gaps | backend.apiOrigin, imageWorker/imageOrigin, releaseWorker/releaseOrigin, admin.signerSha256 are null |

The separate commissioning API deployment may already have a provider URL; do not interpret null in this still-locked manifest as an absent service or provision another backend. Reconcile exact production evidence with the protected manifest before activation. Pages origin in config likewise is not proof of a deployed PWA. Control authentication is live but business/registry mutations, enrollment, resolver and relay remain locked at the previous accepted deployment. Homepage changes must not unlock these paths.

## Next execution, without asking the owner to re-enter known data

1. Read current provider identities and the existing commissioning receipts; verify API origin, Prisma workspace, Turso database/group IDs, Neon project/issuer and the declared Firebase Admin project/app. Finish the existing Order image/Admin release runtime, signer backup and protected config gaps. Deploy the separately scoped Resolver and Relay only after their own runtime and recovery inputs are verified.
2. Back up Control/Relay/Order databases before risky data changes and record backup/restore evidence. Activate the reviewed Control and Order business runtimes through their protected deployment path; do not call registry create/pair against the auth-only runtime or bypass its lock.
3. Populate the verified non-secret inventory once, create the fbmn-order registry record PENDING, then use the existing onboarding export to produce the two public config files. Follow docs/lot06d-onboarding-and-recovery.md; do not hand-type new or guessed resource IDs. No credentials belong in this document, Git, Issue or QR.
4. Issue one short-lived pairing code only when Order is ready to enroll. Transfer it through protected runtime configuration. The Order connector's wrapping secret is a distinct 32-byte base64url secret, NOT the Control APK wrapping secret (64 hex). Preserve the encrypted candidate on uncertain enrollment; reconcile before issuing a replacement code. Remove enrollment secret after confirmed success.
5. Verify first heartbeat, actual inventory and command cursors. Select the Owner from the independently verified Order Neon identity, not implicitly from the Control Super Admin. Invite/claim Owner, verify ACK plus subsequent heartbeat, then RESUME and activate the route. Confirm public routing/QR and pause/lock isolation before recording acceptance.

This file is a preparation/readiness record, not an imported registry, completed pairing, tested backup or permission to activate incomplete infrastructure. Remaining live verification is tracked in Master Plan #2.
