# LOT 06E — compatible live auth-only update

PR #25 merged as f23562b1104c077c7d6848b11258aaa8995d93b3; both main CI runs 48755946634 and 48755947028 passed. Its auth-only build supports read-only recovery on an existing populated registry with a verified link origin. The live API is still the earlier auth-only version from successful deployment 48711592289, job 149736018292:

- source c365700ec2c0104454d0bd6bf106b7317b2dd642; version cpv_rc8nfhdo25hdd7e4dgab0ghz
- same project proj_efbzvt9xba8c7om7od49smet, branch br_mu4m6xpa8cohr6nwfzv36oz5, service cps_rzkrr02qigc09kqiezhjf5lz
- origin https://rzkrr02qigc09kqiezhjf5lz.sin.prisma.build; existing schema receipt f94d5551748476e3079d4f23815332000de680d32a759fb73430ebb034bdaa1b
- authEnabled=true, businessEnabled=false.

Update the existing protected deploy and stop-only reconciliation predecessor pin to this actual live version. The predecessor readiness probe now expects its auth-only contract (not the retired commissioning-only response). After this PR's reviewed main CI succeeds, use the existing exact owner command /deploy fbmn auth <current main SHA>. The artifact still selects index.js and the same stable service and DB. No registry mutation, schema change, reseed, signer, preview or APK release. No new deployment variables are necessary for the currently empty registry. If provider history or live readback differs, fail closed; inspect before retry. This is a protected forward update, not authorization to enable business. Retain the resulting exact compatible artifact/receipt for recovery before a subsequent activation.

## Isolation and actual provider dependencies

Prisma's production environment variables apply to all deployments in a project, and the current repository OIDC token is project-scoped (see Prisma documentation /compute/environment-variables and changelog 2026-10-16). Do not add Resolver or Relay as services inside the existing Control project: they would receive Registry credentials. The separately packaged Resolver can be deployed in its own project; Relay requires its own project and Turso database/token, independent wrapping key, per-NPP credential hash, and Customer-only Firebase service account (project fbmn-order). Existing Control and Order OIDC cannot provision new projects or read their secrets. Do not broaden either token or ask the owner to send private values through GitHub comments. Use separate protected provider project access and exact live inventory for those resources; no guessed URLs or new preview. The user already has separate Firebase client configurations; no duplicate client configuration is required.
