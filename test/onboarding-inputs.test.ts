import assert from "node:assert/strict";
import {test} from "node:test";
import {readFileSync} from "node:fs";
import {onboardingFiles} from "../src/registry-operations";

test("onboarding names scoped Relay credentials without supplying their values or provider authority",()=>{
  // Reuse the documented complete integration fixture by extracting its public
  // sample through the existing TS test module is deliberately avoided: this
  // fixture has no side effects and contains no operational credential.
  const m={repoId:1001,repoOwnerId:100,repoOwnerType:"User",releaseActorId:100,releaseIssue:2,
    repoFullName:"fixture/npp-a",displayName:"NPP A",prismaWorkspaceId:"workspace-a",prismaProjectId:"project-a",prismaServiceId:"service-a",
    apiOrigin:"https://api-a.example.com",tursoUrl:"libsql://npp-a.turso.io",databaseProjectId:"group-a",databaseId:"db-a",
    neonProjectId:"neon-a",neonAuthUrl:"https://ep-npp-a.neonauth.us-east-1.aws.neon.build/neondb/auth",
    cloudflareAccountId:"a".repeat(32),pagesProject:"npp-a",pagesOrigin:"https://npp-a.pages.dev",
    imageWorker:"img-a",imageBucket:"img-a",imageOrigin:"https://img-a.example.com",
    releaseWorker:"apk-a",releaseBucket:"apk-a",releaseOrigin:"https://apk-a.example.com",
    adminApplicationId:"vn.fbmn.nppa",adminSignerSha256:"a".repeat(64),firebaseAdminProjectId:"firebase-a",
    firebaseAdminAppId:"1:100000:android:abcdef1234567890"};
  const bundle=onboardingFiles("npp-a",m,"https://control.example.com");
  assert.deepEqual(bundle.secretInputs,["TURSO_AUTH_TOKEN","FBMN_CONTROL_WRAP_KEY","FBMN_CONTROL_ENROLLMENT_SECRET","FBMN_CUSTOMER_RELAY_TOKEN"]);
  assert.deepEqual(bundle.protectedPublicInputs,["FBMN_CONTROL_ORIGIN","FBMN_CUSTOMER_RELAY_ORIGIN"]);
  for(const name of bundle.secretInputs)assert.ok(!JSON.stringify(bundle.files).includes(name));
  assert.equal(bundle.productionEnabled,false);
  assert.match(readFileSync("docs/lot06d-customer-relay-acceptance.md","utf8"),/not prove external Neon\/FCM delivery/);
});
