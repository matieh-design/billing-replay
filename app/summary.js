'use strict';
(() => {
  const R = globalThis.Replay;
  const escape = value => String(value).replace(/[&<>"']/g, char =>
    ({'&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;'}[char]));
  const count = value => value.toLocaleString('en-US');
  const plural = (value, word, many = word + 's') => count(value) + ' ' + (value === 1 ? word : many);
  const signed = value => (value < 0 ? '−' : value > 0 ? '+' : '') + R.usd(Math.abs(value));
  const sum = (rows, field) => R.sum(rows, row => row[field]);
  const sourceIds = (row, table) => row.refs.find(ref => ref.table === table)?.ids || [];
  const monthName = month => new Intl.DateTimeFormat('en-US', {month:'long', year:'numeric', timeZone:'UTC'})
    .format(new Date(month + '-01T00:00:00Z'));

  function billingLine(label, rows, showDifference = true) {
    const confirmed = rows.filter(row => !row.held && row.diff !== null);
    const figure = (key, format = R.usd) => !confirmed.length && rows.length ? 'Pending' : format(sum(confirmed, key));
    const difference = showDifference ? '<td>' + figure('diff', signed) + '</td>' : '<td aria-label="See the net billing correction above"></td>';
    return '<tr><th scope="row">' + label + '</th><td>' + figure('expected') + '</td><td>' + figure('actual') + '</td>' + difference + '</tr>';
  }

  function correctionGap(rows, evidence) {
    const different = rows.filter(row => row.rev !== null && row.diff !== row.rev)
      .sort((a,b) => Math.abs(b.diff - b.rev) - Math.abs(a.diff - a.rev));
    if (!different.length) return '';

    const reasons = different.map(row => {
      const customer = evidence(row), charge = row.type.toLowerCase();
      if (!row.rev) {
        const document = row.diff < 0 ? 'credit' : (row.billingDocument || 'invoice').toLowerCase();
        const posted = charge === 'usage' && row.earned > 0 ? 'Usage revenue is already accrued.' : 'Posted ' + charge + ' revenue matches the earned amount.';
        return customer + ' needs a ' + R.usd(Math.abs(row.diff)) + ' ' + escape(document) + '. ' + posted;
      }
      const billing = row.diff ? signed(row.diff) + ' billing correction' : 'billing matches';
      return customer + ' (' + escape(charge) + ') · ' + billing + ', ' + signed(row.rev) + ' revenue adjustment.';
    });
    if (reasons.length === 1) return '<aside class="summary-gap"><strong>Why the totals differ</strong><p>' + reasons[0] + '</p></aside>';
    return '<details class="summary-gap"><summary>' + plural(reasons.length, 'charge') + ' with different billing and revenue corrections</summary><ul>' +
      reasons.map(reason => '<li>' + reason + '</li>').join('') + '</ul></details>';
  }

  function closeDecisions(model, evidence, link) {
    const {rows, workspaceCases} = model.report;
    const sections = [];
    const add = (label, items) => {
      if (items.length) sections.push('<div><h3>' + label + '</h3><ul>' + items.map(item => '<li>' + item + '</li>').join('') + '</ul></div>');
    };
    const approvals = new Map(model.data['verified/decisions'].map(d => [d.message, d]));
    const decisions = row => sourceIds(row, 'verified/decisions').map(id => approvals.get(id)).filter(Boolean);
    const held = rows.filter(row => row.held).map(row => {
      const conditional = row.conditionalUsage;
      const basis = conditional?.runs ? 'If ' + count(conditional.runs) + ' runs belonged to this customer, the additional charge would be ' + R.usd(conditional.amount) + '. ' : '';
      const requests = decisions(row).filter(d => d.type === 'requested').map(d =>
        ' The ' + R.usd(R.cents(d.amount_usd)) + ' credit request needs approval.').join('');
      return evidence(row) + ' · ' + basis + escape(row.action) + requests;
    });
    add('Held out of totals', workspaceCases.map(w => link('usage/workspace/' + encodeURIComponent(w.id), w.id) +
      ' · ' + count(w.units) + ' runs await verified ownership.').concat(held));

    const matched = rows.filter(row => !row.held && row.diff === 0 && row.rev === 0);
    const annual = matched.filter(row => row.type === 'Platform' &&
      sourceIds(row, 'verified/terms').some(id => model.terms.get(id)?.cadence === 'annual'));
    if (annual.length) {
      const row = annual[0];
      add('Annual advance billing', [(annual.length > 1 ? plural(annual.length, 'annual platform charge') + ' matched. ' : '') +
        evidence(row) + ' · ' + R.usd(row.actual) + ' covers the advance invoice period. ' + R.usd(row.earned) +
        ' was earned in the service month. No additional charge is due.']);
    }

    const credits = [], metering = [];
    for (const row of matched.filter(row => row.type === 'Usage')) {
      for (const d of decisions(row).filter(d => ['void_credit','approved'].includes(d.type))) {
        credits.push(evidence(row) + ' · ' + R.usd(R.cents(d.amount_usd)) + (d.type === 'void_credit' ? ' voided credit.' : ' approved concession.') +
          ' Net billing of ' + R.usd(row.actual) + ' matches the signed terms and credit evidence.');
      }
      const duplicate = row.notes.find(note => note.startsWith('Repeated meter record'));
      if (duplicate) metering.push(evidence(row) + ' · ' + escape(duplicate) + ' Net billing matches at ' + R.usd(row.actual) + '.');
      if (row.notes.some(note => note.startsWith('Verified usage is within the included allowance'))) {
        metering.push(evidence(row) + ' · ' + count(row.units) + ' of ' + count(row.allowance) + ' included runs used. No usage charge is due.');
      }
    }
    add('Credits and concessions', credits);
    add('Verified usage', metering);
    return sections.length ? '<section class="summary-decisions"><h2>Other close decisions</h2><div id="judgmentRows">' + sections.join('') + '</div></section>' : '';
  }

  R.summaryPage = function summaryPage(model) {
    const {month, cutoff} = model.conf, {report} = model;
    const link = (route, label) => '<a href="#' + escape(route) + '?period=' + encodeURIComponent(month) + '">' + escape(label) + '</a>';
    const evidence = row => link('close/customer/' + encodeURIComponent(row.id) + '/evidence', row.name.replace(/, Inc\.$/, ''));
    const cutoffText = R.cutoffLabel(cutoff);
    const heading = '<div class="op-heading"><div><h1 tabindex="-1">Period summary</h1><p>' + escape(monthName(month)) +
      ' service · Evidence through <time datetime="' + escape(cutoff) + '">' + escape(cutoffText) + '</time></p></div>' +
      '<nav class="summary-links" aria-label="Summary shortcuts">' + link('summary/process', 'Process gaps and fixes') +
      link('actions', 'Open actions') + '</nav></div>';
    const process = R.processFindings(model);
    if (model.draft || report.globalHold) {
      const message = report.globalHold
        ? '<h2>Source reconciliation on hold</h2><p>Resolve the source discrepancies and rerun this period before proposing corrections or entries. ' +
          link('actions/sources', 'Review source issues in Actions') + '</p>'
        : '<h2>Awaiting finalized billing and the general ledger</h2><p>' + link('billing', 'Review the pre-issue charges') +
          ' or ' + link('settings', 'import the finalized period') + ' to calculate billing corrections and close adjustments.</p>';
      return '<div class="period-summary">' + heading + '<section class="period-strip"><div>' + message + '</div></section>' + process + '</div>';
    }

    const {rows, totals, entries} = report;
    const confirmed = rows.filter(row => !row.held && row.diff !== null);
    const heldCount = rows.length - confirmed.length, pending = heldCount > 0 && !confirmed.length;
    const amount = (value, format = R.usd) => pending ? 'Pending' : format(value);
    const billingRows = ['Platform','Usage'].map(type => billingLine(type, rows.filter(r => r.type === type))).join('');
    const reclasses = entries.filter(e => !e.debit.startsWith('4') && !e.credit.startsWith('4'));
    const changesByFinding = new Map(reclasses.map(e => [e.finding, e]));
    const changed = confirmed.filter(row => row.diff || row.rev || changesByFinding.has(row.id))
      .sort((a,b) => Math.abs(b.diff) - Math.abs(a.diff) || Math.abs(b.rev) - Math.abs(a.rev));
    const corrections = changed.map(row => {
      const entry = changesByFinding.get(row.id);
      const reclass = entry ? '<small>' + R.usd(entry.amount) + ' · Dr ' + escape(entry.debit) + ' / Cr ' + escape(entry.credit) + '</small>' : '';
      return '<tr><th scope="row">' + evidence(row) + '<small>' + row.type + '</small></th><td>' +
        escape(row.billingDocument || (row.rev ? 'Revenue adjustment' : 'Balance reclassification')) + reclass + '</td><td class="num" data-label="Billing">' +
        signed(row.diff) + '</td><td class="num" data-label="Revenue">' + signed(row.rev) + '</td></tr>';
    }).join('');
    const correctionTable = corrections ? '<div class="summary-scroll"><table class="summary-corrections"><thead><tr><th>Customer</th><th>Correction</th><th>Billing</th><th>Revenue</th></tr></thead><tbody id="corrections">' +
      corrections + '</tbody></table></div>' : '<p class="op-empty">' + (pending ? 'All charge comparisons are awaiting review.' : 'No confirmed customer billing or revenue corrections.') + '</p>';
    const journal = '<div class="summary-entry"><span id="entryNote">' + plural(entries.length, 'proposed journal entry', 'proposed journal entries') +
      (reclasses.length ? ' · ' + plural(reclasses.length, 'balance sheet reclassification') + ' (' + R.usd(sum(reclasses,'amount')) + ', zero revenue effect)' : '') +
      '</span>' + link('close/journal', 'Journal entries and Excel support') + '</div>';

    return '<div class="period-summary">' + heading + '<section class="summary-position" aria-label="Confirmed corrections"><div class="summary-net"><h2>Net billing correction</h2>' +
      '<strong id="netBilling">' + amount(totals.under - totals.over, signed) + '</strong><dl><div><dt>Underbilled</dt><dd id="under">' + amount(totals.under) +
      '</dd></div><div><dt>Overbilled</dt><dd id="over">' + amount(totals.over) + '</dd></div></dl>' + link('billing','Billing detail') + '</div>' +
      '<div class="summary-adjustment"><h2>Proposed revenue adjustment</h2><strong id="revenueAdjustment">' + amount(totals.revenue, signed) +
      '</strong><dl><div><dt>Earned</dt><dd id="earned">' + amount(sum(confirmed,'earned')) + '</dd></div><div><dt>Posted</dt><dd id="posted">' +
      amount(sum(confirmed,'posted')) + '</dd></div></dl>' + link('close','Revenue reconciliation') + '</div></section>' + correctionGap(confirmed, evidence) +
      '<section class="summary-proof"><h2>Expected against issued</h2>' +
      '<table class="summary-amounts"><thead><tr><th scope="col">Charge</th><th scope="col">Expected</th><th scope="col">Issued, net</th><th scope="col">Difference</th></tr></thead><tbody id="billingRows">' +
      billingRows + '</tbody><tfoot id="billingTotal">' + billingLine('Total', rows, false) + '</tfoot></table>' +
      '<p class="summary-note">Advance fees cover the full invoice periods spanning this month. Issued charges are net of credits. ' +
      plural(confirmed.length, 'confirmed charge') + ' across ' + plural(new Set(confirmed.map(r => r.accountId)).size, 'customer') + '.' +
      (heldCount ? ' ' + plural(heldCount,'charge') + ' held out of totals.' : '') + '</p></section>' + process +
      '<section class="summary-details"><div class="summary-heading"><h2>Customer corrections</h2>'  +
      '</div>' + correctionTable + journal + '</section>' + closeDecisions(model, evidence, link) + '</div>';
  };
})();
