// Compute SDK AppDetail uses optional fields for absent live deployment/domain.
// This is an SDK DTO check, not a raw provider-response validator. The separate
// CLI prepare() readback still requires explicit nulls and exact branch pins.
const absent=value=>value===null||value===undefined;
const need=(ok,code)=>{if(!ok)throw Error(code);};
export function verifyInitialApiService(service,expected){
  need(service?.id===expected.id,'service_id_mismatch');
  need(service?.projectId===expected.projectId,'service_project_mismatch');
  need(service?.name===expected.name,'service_name_mismatch');
  need(service?.region===expected.region,'service_region_mismatch');
  // Never accept a live ID/domain, blank string, false, zero, or malformed value.
  need(absent(service.latestDeploymentId)&&absent(service.appEndpointDomain),'unexpected_live_version');
}
