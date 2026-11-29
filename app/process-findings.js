'use strict';
(() => {
  const R = globalThis.Replay;
  const escape = value => String(value ?? '').replace(/[&<>"']/g, c =>
    ({'&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;'}[c]));
  const count = value => value.toLocaleString('en-US');

  R.processFindings = function processFindings(model) {
    const {report, conf, draft} = model;
    const issues = [];
    const link = (route, label) => '<a href="#' + escape(route) + '?period=' + encodeURIComponent(conf.month) + '">' + escape(label) + '</a>';
    function customer(row, observation) {
      return link('close/customer/' + encodeURIComponent(row.id) + '/evidence', row.name.replace(/, Inc\.$/, '')) +
        ' · ' + escape(observation);
    }
    function issue(title, evidence, action, owner, prevention) {
      if (!evidence.length) return;
      const list = items => '<ul>' + items.map(fact => '<li>' + fact + '</li>').join('') + '</ul>';
      const additional = evidence.length - 2;
      const more = additional > 0 ? '<details><summary>' + count(additional) +
        (additional === 1 ? ' more workpaper' : ' more workpapers') + '</summary>' + list(evidence.slice(2)) + '</details>' : '';
      issues.push('<tr><th scope="row"><strong>' + title + '</strong>' + list(evidence.slice(0, 2)) + more +
        '</th><td data-label="At this close">' + action + '</td><td data-label="Prevent a repeat"><strong>' +
        owner + '</strong><p>' + prevention + '</p></td></tr>');
    }

    if (report.globalHold) {
      const failed = report.controls.filter(c => c.status === 'Hold');
      issue('Source records do not reconcile', failed.map(c => link('actions/sources', c.name) +
        ' · Expected ' + escape(c.expected) + ', observed ' + escape(c.observed) + '.'),
      'Resolve the differences with the source owners and rerun the period before approving corrections.',
      'Finance Systems', 'Validate incoming records against independent source totals before accepting the period.');
    } else {
      const workspaces = report.workspaceCases;
      issue('Usage has no verified billing owner', workspaces.map(w => link('usage/workspace/' + encodeURIComponent(w.id), w.id) +
        ' · ' + count(w.units) + ' runs across ' + count(w.ids.length) + ' meter records.'),
      'Hold the affected runs out of billing and revenue until the customer and ownership dates are verified.',
      'Product Operations', 'Require a customer ID when provisioning a workspace. Keep dated ownership changes and route unmatched meter records for review.');

      if (!draft) {
        const confirmed = report.rows.filter(r => !r.held);
        const price = [], amended = [], missing = [], late = [], duplicate = [], books = [], other = [];
        const assetEntries = new Map(report.entries.filter(e => e.debit === '1160' || e.credit === '1160').map(e => [e.finding, e]));
        for (const row of confirmed) {
          const note = prefix => row.notes.find(n => n.startsWith(prefix));
          const rate = note('Invoice unit price ');
          if (rate) price.push(customer(row, rate.replace('; signed price ', ' against a signed price of ')));
          const oldAllowance = row.diff && note('The finalized invoice matches the original allowance');
          const catchup = row.type === 'Platform' && row.diff > 0 && row.math.some(([label]) => label === 'Signed catch-up charge') &&
            row.refs.find(ref => ref.table === 'verified/terms')?.ids.some(id => {
              const amount = model.terms.get(id)?.catchup_usd;
              return amount && R.cents(amount) === row.diff;
            });
          if (oldAllowance || catchup) {
            amended.push(customer(row, oldAllowance ? 'The invoice used the previous allowance. The signed terms give ' +
              R.usd(row.expected) + ' against ' + R.usd(row.actual) + ' billed.' : 'The ' + R.usd(row.diff) + ' platform shortfall equals the signed catch-up.'));
          }
          const noBill = row.diff > 0 && row.billingDocument === 'Initial invoice';
          if (noBill) missing.push(customer(row, R.usd(row.expected) + ' in expected ' + row.type.toLowerCase() + ' charges had no finalized invoice.'));
          const afterInvoice = row.notes.find(n => n.includes('arrived after invoice finalization'));
          if (afterInvoice) {
            const accrued = row.diff > 0 && row.rev === 0 ? ' The ledger already includes the ' + R.usd(row.diff) + ' shortfall.' : '';
            late.push(customer(row, afterInvoice.split('. Latest ingestion')[0] + '.' + accrued));
          }
          const repeated = note('Repeated meter record ');
          if (repeated) duplicate.push(customer(row, repeated.replace('; ', '. ')));
          const asset = assetEntries.get(row.id);
          if (row.type === 'Platform' && (row.rev || asset)) {
            const recognition = row.rev ? R.usd(row.earned) + ' earned from signed terms against ' + R.usd(row.posted) + ' posted. ' : '';
            books.push(customer(row, (recognition + (asset ? 'A separate ' + R.usd(asset.amount) + ' contract-asset reclassification has zero revenue effect.' : '')).trim()));
          }
          if ((row.diff && !(rate || oldAllowance || catchup || noBill || afterInvoice)) || (row.type === 'Usage' && row.rev && !row.diff)) {
            other.push(customer(row, row.diff ? R.usd(row.expected) + ' expected against ' + R.usd(row.actual) + ' issued.' :
              R.usd(row.earned) + ' earned against ' + R.usd(row.posted) + ' posted.'));
          }
        }
        issue('Invoiced rates differ from signed rates', price,
          'Correct the unit rate. Issue a supplemental invoice or linked credit in NetSuite for the difference.',
          'Billing Operations', 'Compare draft unit prices to the effective signed rate before finalizing invoices.');
        const later = report.followups.map(f => link('actions/followups/'+encodeURIComponent(f.document)+'/'+encodeURIComponent(f.period),
          f.name.replace(/, Inc\.$/, '')+' · '+f.period+' follow-up'));
        issue('Billing missed amended terms', amended.concat(later),
          (amended.length ? 'Apply the signed terms from their effective date and correct this period’s billing in NetSuite. ' : '') +
          (later.length ? 'Flag later-service differences for their billing cycle.' : ''),
          'Contract Operations', 'Send each signed change to Billing with its effective date. Verify the allowance, catch-up or new price on the first affected invoice.');
        issue('Expected charges have no issued invoice', missing,
          'Verify the original service period and issue the missing charge in NetSuite.',
          'Billing Operations', 'Match active contract charges and billable usage to finalized invoice lines after each billing run. Investigate every unmatched charge.');
        issue('Usage arrives after invoice finalization', late,
          'Bill the supported true-up in NetSuite. Clear the amount already accrued against the unbilled receivable and book any remaining revenue adjustment from the workpaper.',
          'Metering and Billing', 'Track ingestion time alongside service date. After each billing cutoff, reprice newly arrived records against the issued invoice.');
        issue('Meter exports contain duplicate records', duplicate,
          'Count each active meter record once and retain the duplicate ID in the workpaper.',
          'Metering', 'Deduplicate on record ID as events arrive. Flag conflicting versions and reconcile daily run totals to the meter source.');
        issue('Posted contract balances need adjustment', books,
          'Review the recognition adjustment and any contract-asset reclassification. Post the supported entries in NetSuite.',
          'Revenue Accounting', 'Match each signed amendment to its revenue plan. Compare earned and posted revenue by customer at close, separately from invoice amounts.');
        issue('Other billing or posting differences', other,
          'Trace the difference to the signed terms, issued lines and posted revenue before making the supported correction.',
          'Revenue Accounting', 'Run the customer-level comparison each close and investigate unresolved differences with Billing.');
        const held = report.rows.filter(r => r.usageReview || (r.held && (!r.attributionHold || !workspaces.length)));
        issue('Customer charges need additional evidence', held.map(r => customer(r, r.usageReview || r.action)),
          'Resolve the open evidence on each affected charge before approving a correction.',
          'Billing Operations', 'Check the ownership, signed dates and billing coverage during the billing run. Route unresolved charges to their source owner.');
      }
    }
    const heading = '<section class="process-findings" aria-labelledby="processTitle"><h2 id="processTitle">Process gaps and fixes</h2>';
    if (!issues.length) return heading + '<p>' + (draft ? 'An issued-billing and accounting close is needed to assess the full process.' :
      'The available close evidence shows no billing, metering or revenue process gaps for this period.') + '</p></section>';
    return heading + '<table class="process-table"><thead><tr><th scope="col">Process gap and evidence</th>' +
      '<th scope="col">At this close</th><th scope="col">Prevent a repeat</th></tr></thead><tbody>' +
      issues.join('') + '</tbody></table></section>';
  };
})();
