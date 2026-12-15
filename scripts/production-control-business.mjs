// Separate candidate entrypoint. The existing auth-only deploy workflow
// continues to use index.js. No environment switch can select this entrypoint.
import {createRequire} from 'node:module';
import {directoryConfig} from './production-resolver-storage.mjs';
import {controlPlan,controlRuntimeConfig,controlLinkOrigin} from './production-control-config.mjs';
export {controlPlan as businessPlan,verifyControlSchema as verifyBusinessSchema} from './production-control-config.mjs';
const require=createRequire(import.meta.url);
const {Registry}=require('./dist/src/registry.js');
const {Connector}=require('./dist/src/connector.js');
const {controlService}=require('./dist/src/service.js');
const {checkedOrigin,secret}=require('./dist/src/validation.js');
export function businessConfig(env,plan){
 const {config,admin}=controlRuntimeConfig(env,plan);
 const linkOrigin=controlLinkOrigin(env);
 const resolverKey=secret(env.FBMN_RESOLVER_LOOKUP_KEY);
 const directory=directoryConfig(env);
 return {config,admin,linkOrigin,resolverKey,...(directory?{directory}:{})};
}
export function businessServer(db,plan,admin,linkOrigin,resolverKey,projection){
 controlPlan(plan);
 const proof={status:'ready',instance:plan.instance,sourceSha:plan.sourceSha,schemaSha256:plan.sha256,businessEnabled:true,authEnabled:true,...(projection?{resolverDirectory:true}:{})};
 const server=controlService(new Registry(db,checkedOrigin(linkOrigin),undefined,projection),new Connector(db,undefined,projection),admin,secret(resolverKey),proof);
 return {server,proof};
}
