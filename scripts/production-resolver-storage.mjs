// Staged cutover: absent pair preserves the existing runtime; a partial or
// wrong-role configuration is refused. Once configured, a DB failure never
// falls back to Control lookup. Use separate read-only and writer DB tokens.
export function directoryConfig(env){
 const url=env.FBMN_RESOLVER_DB_URL,authToken=env.FBMN_RESOLVER_DB_AUTH_TOKEN;
 if(url===undefined&&authToken===undefined)return undefined;
 if(url!=='libsql://fbmn-resolver-milktea.aws-ap-southeast-1.turso.io'||
    typeof authToken!=='string'||!authToken||authToken!==authToken.trim()||authToken.length>8192||
    authToken===env.FBMN_RESOLVER_LOOKUP_KEY||authToken===env.TURSO_AUTH_TOKEN)throw Error('resolver_database_refused');
 return {url,authToken};
}
