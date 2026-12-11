# LOT 06E: Control account setup and activation dependencies

Source of truth: milktea-cus/FBMN-Order#2. This change prepares the existing Control Android and authentication adapter. It does not activate the production business runtime, publish an APK, create a Super Admin, or pair an NPP.

## Observed production configuration, 11 December 2026

- Control API origin: https://rzkrr02qigc09kqiezhjf5lz.sin.prisma.build (commissioning deployment 48693365730).
- Order API origin: https://mzp3zeom4lzm4lze5j4c71y3.sin.prisma.build (commissioning deployment 48693390332).
- Control Neon: project dawn-boat-73235888, branch br-wild-snow-biovvsyf, database neondb. Provider base URL: https://ep-mute-wave-bi3kijy9.neonauth.c-5.ap-southeast-1.aws.neon.tech/neondb/auth.
- Added the exact Control API origin to this Control Neon trusted-origin list and verified readback. No wildcard, localhost, Order origin, provider password, or signup change.
- Read-only directory count: zero users, zero verified users. A user-designated Super Admin email is still required. A GitHub email or another project's user is not an authorization source.
- Control email/password signup remains disabled, email verification is required (OTP), automatic sign-in after verification is disabled, and password reset revokes sessions. Control still uses shared Neon email delivery; configure a dedicated production sender before real account acceptance. Do not copy Order SMTP secrets.

## Account setup for an explicitly provisioned administrator

The administrator must be created in the independent Control Neon directory only after the owner supplies the intended email. Bind the returned provider subject and the confirmed email in the protected Super Admin allowlist. Do not mark emailVerified manually, assign privileges from an email alone, publish the allowlist in Git, or enable public signup. A provisioned user has no password.

The Android login page offers two separate operations: verify email and set/reset password. Each starts by requesting an OTP, then submits the OTP (and a new password for reset) to the existing Control backend. Requests are restricted to already allowlisted emails. Provider URLs and Origin are fixed server-side. The native client never chooses an issuer, subject, role or callback. The backend bounds and rate-limits input and delegates code validation, expiry and password changes to Neon. Successful setup returns only {ok:true}; no cookie, token, user record, password or OTP is returned or logged. The user must explicitly sign in afterward; the existing exact subject/email, verified-email and fresh-session checks remain authoritative.

The native page clears entered secrets after submission, on disposal and on application backgrounding. No code/password is persisted. Failed/ambiguous confirmations are not automatically retried. A code is entered only in the app, never in an Issue or chat.

Endpoint contracts verified against official Better Auth Email OTP documentation: https://better-auth.com/docs/plugins/email-otp. The adapter uses send-verification-otp, verify-email, request-password-reset and reset-password under /email-otp/. The transport tests do not prove provider email delivery or live OTP acceptance; those require the actual designated account.

## Release and next activation work

mobile/config/production.json holds only the independently observed public API origin for an eventual protected signed build using --dart-define-from-file. It is not read by default: normal/debug CI remains unconfigured and does not contact production. This file does not replace signing, R2 updater validation or release authorization.

The current production entrypoint is still commissioning-only; src/index.ts remains production-locked. Merging this preparation must not be reported as live login acceptance. Do not rerun the first-live deploy command on an already-live service or reinitialize Turso.

Remaining activation dependencies: confirmed Control Super Admin identity and dedicated sender, protected runtime/release configuration, independent Resolver/Relay credentials and Relay storage, initial NPP enrollment with persistent wrapping key, Owner claim/heartbeat/route checks, Control signing/R2 updater and device acceptance. The existing live commissioning services remain unchanged until the reviewed activation release has these prerequisites. No preview or new NPP is required.
