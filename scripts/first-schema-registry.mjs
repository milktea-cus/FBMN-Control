// Control registry baseline is pinned to the exact reviewed migration.
import {readFileSync,readdirSync,writeFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {canonical,schemaQuery,receiptSql,hash,validatePlan} from './first-schema-core.mjs';
const name='20261209000000_control_registry',blob='ad0b1a42a15894a4ba2e40aebf8e013504d009f6';
export function registryPlan(sourceSha){
 const root=new URL('../prisma/migrations/',import.meta.url);
 if(JSON.stringify(readdirSync(root,{withFileTypes:true}).filter(x=>x.isDirectory()).map(x=>x.name))!==JSON.stringify([name]))throw Error('registry migration set changed');
 const bytes=readFileSync(new URL(name+'/migration.sql',root));
 if(createHash('sha1').update('blob '+bytes.length+'\0').update(bytes).digest('hex')!==blob)throw Error('registry migration changed');
 const db=new DatabaseSync(':memory:');
 try{
  db.exec(bytes.toString('utf8'));
  if(db.prepare('PRAGMA foreign_key_check').all().length)throw Error('registry FK invalid');
  for(const {name} of canonical(db.prepare(schemaQuery).all()).filter(x=>x.type==='table')){
   if(!/^[A-Za-z0-9_]+$/.test(name)||db.prepare('SELECT count(*) AS n FROM "'+name+'"').get().n!==0)throw Error('registry seed refused');
  }
  db.exec(receiptSql);
  const schema=canonical(db.prepare(schemaQuery).all()),receipts=[{migration:name,sha256:hash(bytes)}];
  return validatePlan({instance:'fbmn-control',sourceSha,schema,receipts,sha256:hash(JSON.stringify({schema,receipts}))});
 }finally{db.close();}
}
