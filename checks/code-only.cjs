'use strict';
const fs=require('node:fs');
const {execFileSync}=require('node:child_process');
const path=require('node:path');
const root=path.resolve(__dirname,'..');
const files=execFileSync('git',['ls-files','--cached','--others','--exclude-standard','-z'],{cwd:root,encoding:'utf8'}).split('\0').filter(Boolean);
const invalid=[];
const binaryHeaders=['255044462d','504b0304','5047444d50','53514c69746520666f726d6174203300'];
for(const file of files){
  const target=path.join(root,file);
  if(!fs.existsSync(target))continue; // The index may still track a file being removed locally.
  const archived=/^(?:October(?: results)?|checks\/fixtures|published|dist|uploads)\//i.test(file);
  const dataFile=/\.(?:csv|tsv|ndjson|jsonl|xlsx?|ods|pdf|zip|dump|sqlite3?|db|parquet|arrow|bak|tar|gz)$/i.test(file);
  if(archived||dataFile){invalid.push(file);continue;}
  const bytes=fs.readFileSync(target);
  if(binaryHeaders.some(prefix=>bytes.subarray(0,prefix.length/2).toString('hex')===prefix)){invalid.push(file);continue;}
  if(!/\.(?:[cm]?[jt]sx?|html?|json|sql|xml|ya?ml|txt|md)$/i.test(file)||file.startsWith('app/vendor/'))continue;
  const source=bytes.toString('utf8');
  if(/\bCOPY\s+[^;\n]+\bFROM\s+stdin\s*;/i.test(source) ||
     /^\s*INSERT\s+INTO\s+[^;]+\bVALUES\s*\(\s*'[^'$]+'(?:,\s*'[^'$]+'){2}/im.test(source) && /\.sql$/i.test(file) ||
     /["'](?:product_usage|salesforce_accounts|netsuite_gl_detail|stripe_invoices)\.csv["']\s*:\s*["'][^"']{3,}(?:\\r)?\\n[^"']{8,}/.test(source) ||
     /(?:^|\s)(?:record_id,product_account_id,sku|document_id,contract_id,salesforce_account_id),[^\n]+\n[\w-]+,/.test(source) ||
     /(?:["']|;base64,)JVBERi0[A-Za-z0-9+/]{48}/.test(source) ||
     (file!=='app/journal-template.js' && /(?:["']|;base64,)UEsDB[A-Za-z0-9+/]{48}/.test(source)))invalid.push(file);
}
if(invalid.length){console.error('Remove data files or embedded financial records from source control:\n'+invalid.join('\n'));process.exitCode=1;}
else console.log('Tracked files satisfy the code-only repository checks.');
