// A service may already have its assigned hostname with no live deployment.
// Only latestDeploymentId establishes live-version state. The independent CLI
// readback still verifies the exact production branch and listed live mapping.
const absent=value=>value===null||value===undefined;
const need=(ok,code)=>{if(!ok)throw Error(code);};
const kind=value=>value===null?'null':value===undefined?'omitted':typeof value==='string'?(value.length?'present':'empty'):'invalid';
const providerDomain=value=>absent(value)||(typeof value==='string'&&value.length<=270&&/^(?:https:\/\/)?(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+prisma\.(?:build|app)\/?$/.test(value));
export function verifyInitialApiService(service,expected){
  need(service?.id===expected.id,'service_id_mismatch');
  need(service?.projectId===expected.projectId,'service_project_mismatch');
  need(service?.name===expected.name,'service_name_mismatch');
  need(service?.region===expected.region,'service_region_mismatch');
  // Fixed classifications only; no response bodies, domain values or secrets.
  console.info('FBMN SDK live-state: '+JSON.stringify({latestDeploymentId:kind(service.latestDeploymentId),appEndpointDomain:kind(service.appEndpointDomain)}));
  need(absent(service.latestDeploymentId),'unexpected_live_version');
  // A reserved provider hostname is not a promoted version. Still reject
  // arbitrary origins, credentials, ports, paths, queries and malformed values.
  need(providerDomain(service.appEndpointDomain),'deployment_origin_invalid');
}
