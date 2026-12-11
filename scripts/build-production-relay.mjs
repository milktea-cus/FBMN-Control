// Produce a standalone Relay from the exact locked application dependencies.
// No Prisma, Control registry, admin authentication module or database is copied.
import {readFileSync,writeFileSync,mkdirSync,cpSync,existsSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {createHash} from 'node:crypto';
const out=resolve(process.argv[2]),dir=join(out,'relay'),lock=JSON.parse(readFileSync(join(out,'package-lock.json'),'utf8'));
const root={name:'fbmn-relay',version:'0.1.0',private:true,type:'commonjs',dependencies:{'@libsql/client':lock.packages['node_modules/@libsql/client'].version}};
mkdirSync(dir);mkdirSync(join(dir,'node_modules'));
const selected={'':root},seen=new Set(),pending=['@libsql/client'];
while(pending.length){
 const name=pending.pop();if(seen.has(name))continue;seen.add(name);
 if(!/^(?:@[a-z0-9._-]+\/)?[a-z0-9._-]+$/.test(name)||/prisma/.test(name))throw Error('relay_dependency_refused');
 const path='node_modules/'+name,row=lock.packages[path];
 if(!row)continue; // e.g. optional ws peer native extensions not in lock.
 const from=join(out,path);
 if(!existsSync(from))continue; // platform-specific optional package.
 selected[path]=row;
 mkdirSync(join(dir,path,'..'),{recursive:true});cpSync(from,join(dir,path),{recursive:true});
 pending.push(...Object.keys({...row.dependencies,...row.optionalDependencies,...row.peerDependencies}));
}
writeFileSync(join(dir,'package.json'),JSON.stringify(root)+'\n');
writeFileSync(join(dir,'package-lock.json'),JSON.stringify({name:root.name,version:root.version,lockfileVersion:3,requires:true,packages:selected})+'\n');
for(const name of ['relay','fcm','http','validation'])cpSync(join(out,'dist/src',name+'.js'),join(dir,name+'.js'));
for(const [file,target] of [['production-relay-config.mjs','config.mjs'],['production-relay-runtime.mjs','runtime.mjs'],['production-relay-boot.mjs','index.mjs']])
 cpSync(new URL(file,import.meta.url),join(dir,target));
const db=new DatabaseSync(':memory:');
try{
 db.exec(readFileSync(new URL('../relay/schema.sql',import.meta.url),'utf8'));
 const schema=db.prepare("SELECT type,name,tbl_name,sql FROM sqlite_schema WHERE substr(name,1,7) != 'sqlite_' AND sql IS NOT NULL ORDER BY CASE type WHEN 'table' THEN 0 ELSE 1 END,name").all().map(({type,name,tbl_name,sql})=>({type,name,tbl_name,sql}));
 writeFileSync(join(dir,'schema.json'),JSON.stringify({schema,sha256:createHash('sha256').update(JSON.stringify(schema)).digest('hex')})+'\n');
}finally{db.close();}
