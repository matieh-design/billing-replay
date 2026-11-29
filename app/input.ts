import * as units from './units.ts';
import * as terms from './contract-terms.ts';
export * from './units.ts';

export const schema = {
    salesforce_accounts:'AccountId|AccountName|StripeCustomerId__c|NetSuiteCustomerInternalId__c',
    product_account_mapping:'product_account_id|salesforce_account_id|effective_from|effective_to|mapping_updated_at',
    contract_register:'document_id|contract_id|salesforce_account_id|document_type|document_filename|signed_at|effective_from|effective_to|supersedes_document_id|billing_loaded_at',
    product_usage:'record_id|product_account_id|sku|service_date|units|ingested_at|record_status|replaces_record_id|batch_id',
    usage_batch_controls:'service_date|batch_id|distinct_active_record_count|active_units_total|extracted_at',
    stripe_invoices:'id|number|customer_id|status|created|finalized_at|total|subtotal|total_discount_amount|currency',
    stripe_invoice_lines:'id|invoice_id|product_id|period_start|period_end|amount|discount_amount|quantity|unit_amount_decimal',
    stripe_credit_notes:'id|number|invoice_id|customer_id|status|created|voided_at|amount|currency',
    stripe_credit_note_lines:'id|credit_note_id|invoice_line_item_id|amount|service_start|service_end_exclusive',
    netsuite_gl_detail:'Internal ID|Line ID|Document Number|Posting Period|Account Number|Customer Internal ID|Debit|Credit|Created At|External Source ID|Revenue Plan ID|Date',
    netsuite_opening_balances:'Customer Internal ID|Account Number|As Of Date|Debit Balance|Credit Balance|Source Reference',
    netsuite_revenue_plan_detail:'Revenue Plan ID|Revenue Element ID|Source Document ID|Customer Internal ID|Plan Type|Posting Period|Recognized Amount|Journal Internal ID|Plan Updated At',
    'verified/terms':'document_id|effective_from|effective_to|page|clause|cadence|annual_usd|invoice_usd|allowance_runs|rate_usd|invoice_change_from|catchup_usd|increment_usd|final_credit_usd|pdf_sha256',
    'verified/decisions':'account_id|service_month|type|amount_usd|message|page|known_at|note',
    'verified/source_counts':'source|expected_rows','verified/checks':'name|rule|reference'
} as const;

export const keys: Record<string, string[]> ={salesforce_accounts:['AccountId'],product_account_mapping:['product_account_id','effective_from'],contract_register:['document_id'],product_usage:['record_id'],usage_batch_controls:['batch_id'],stripe_invoices:['id'],stripe_invoice_lines:['id'],stripe_credit_notes:['id'],stripe_credit_note_lines:['id'],netsuite_gl_detail:['Internal ID','Line ID'],netsuite_opening_balances:['Customer Internal ID','Account Number'],netsuite_revenue_plan_detail:['Revenue Plan ID','Revenue Element ID','Posting Period','Source Document ID'],'verified/terms':['document_id'],'verified/decisions':['message'],'verified/checks':['name'],'verified/source_counts':['source']};

export type SourceRow = Record<string, string>;
type SourceName = keyof typeof schema;
type Columns<S extends string> = S extends `${infer First}|${infer Rest}` ? First | Columns<Rest> : S;
export type SourceTables = Record<string, SourceRow[]> & {
  [Name in SourceName]: (SourceRow & Record<Columns<typeof schema[Name]>, string>)[];
};
export interface SourceBundle {
  files: Record<string, string>;
  hashes: Record<string, string>;
}

export function parseCSV(source: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [], field = '', quoted = false, closed = false;
  source = source.replace(/^\uFEFF/, '');
  for (let i = 0; i < source.length; i++) {
    const c = source[i];
    if (quoted) {
      if (c === '"' && source[i + 1] === '"') { field += '"'; i++; }
      else if (c === '"') { quoted = false; closed = true; }
      else field += c;
    } else if (c === ',' || c === '\r' || c === '\n') {
      row.push(field);
      field = ''; closed = false;
      if (c !== ',') {
        if (c === '\r' && source[i + 1] === '\n') i++;
        rows.push(row); row = [];
      }
    } else if (c === '"' && !field && !closed) quoted = true;
    else {
      if (closed || c === '"') throw Error('Invalid quoted CSV field');
      field += c;
    }
  }
  if (quoted) throw Error('Unclosed quoted CSV field');
  if (field || closed || row.length) { row.push(field); rows.push(row); }
  return rows;
}

export function provenance(bundle: SourceBundle): boolean {
  const flags = ['verified/run.json', 'draft_run.json', 'evidence_run.json']
    .filter(path => Object.hasOwn(bundle.files, path)).map(path => {
      const cfg: unknown = JSON.parse(bundle.files[path]);
      if (!cfg || typeof cfg !== 'object' || Array.isArray(cfg) ||
          ('example' in cfg && typeof cfg.example !== 'boolean')) {
        throw Error('Invalid source flag in ' + path + '. Use a JSON boolean for the example field.');
      }
      return 'example' in cfg && cfg.example === true;
    });
  if (new Set(flags).size > 1) throw Error('Test and operational manifests cannot be mixed. Select files with the same provenance.');
  return flags[0] === true;
}

export function read(bundle: SourceBundle): SourceTables;
export function read<Name extends SourceName>(bundle: SourceBundle, names: Name[]): Pick<SourceTables, Name>;
export function read(bundle: SourceBundle, names = Object.keys(schema) as SourceName[]) {
  const data: Record<string, SourceRow[]> = {};
  for (const name of names) {
    const source = bundle.files[name + '.csv'];
    if (typeof source !== 'string') throw Error('Missing ' + name + '.csv');
    try {
      const [header, ...lines] = parseCSV(source);
      if (!header || new Set(header).size !== header.length || schema[name].split('|').some(h => !header.includes(h))) {
        throw Error('Missing or duplicate column header');
      }
      data[name] = lines.filter(row => row.length !== 1 || row[0] !== '').map((fields, i) => {
        if (fields.length !== header.length) throw Error('Wrong field count on record ' + (i + 2));
        return Object.fromEntries(header.map((h, j) => [h, fields[j]]));
      });
    } catch (error) { throw Error(name + '.csv — ' + (error instanceof Error ? error.message : String(error))); }
  }
  return data;
}

export function sourceRows(rows: SourceRow[], columns: string[]) {
  return rows.map(row => columns.map(key => row[key]).join(' / '));
}
export const ref = (table: string, rows: SourceRow[], label: string) => ({table, ids: sourceRows(rows, keys[table]), label});
export function csv(rows: unknown[][]): string {
  function field(value: unknown) {
    let text = String(value ?? '');
    if (/^[\t\r\n ]*[=+@-]/.test(text) && !/^[-+]?\d+(?:\.\d+)?$/.test(text)) text = "'" + text;
    return '"' + text.replace(/"/g, '""') + '"';
  }
  return rows.map(row => row.map(field).join(',')).join('\r\n') + '\r\n';
}

export const replayInputs = {schema, keys, provenance, read, parseCSV, ref, csv, sourceRows, ...units, ...terms};
Object.assign(globalThis, {Replay: replayInputs});
