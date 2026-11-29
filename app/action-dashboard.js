'use strict';
(() => {
  const R = globalThis.Replay;
  const escape = value => String(value ?? '').replace(/[&<>"']/g, c =>
    ({'&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;'}[c]));
  const monthName = month => new Intl.DateTimeFormat('en-US', {month:'long', year:'numeric', timeZone:'UTC'})
    .format(new Date(month + '-01T00:00:00Z'));
  const anchor = (route, text) => '<a href="' + escape(route) + '">' + escape(text) + '</a>';
  const areas = ['Contracts', 'Usage', 'Billing and close'];
  const number = value => value.toLocaleString('en-US');
  const counted = (value, label) => number(value) + ' ' + label + (value === 1 ? '' : 's');

  function workload(actions) {
    const filters = areas.map(area => {
      const count = actions.filter(a => a.group === area).length;
      return '<button type="button" class="action-bar" data-action-filter="' + area + '" aria-pressed="false" aria-controls="actionQueue">' +
        '<span>' + area + '</span><span class="action-track" aria-hidden="true"><i style="width:' + count / actions.length * 100 +
        '%"></i></span><strong>' + number(count) + '</strong></button>';
    });
    return '<section class="action-workload" aria-labelledby="workloadTitle"><div class="action-panel-head"><h2 id="workloadTitle">Work by area</h2>' +
      '<button type="button" class="action-all" data-action-filter="All" aria-controls="actionQueue" aria-pressed="true">All areas</button></div>' +
      '<p class="action-chart-help">Select an area to filter the work queue.</p><div class="action-bars">' + filters.join('') + '</div></section>';
  }

  function spotlight(report, actions, route) {
    let title, body, target, label;
    const sourceAction = actions.find(a => a.sourceException);
    if (sourceAction) {
      title = 'Source files need attention';
      body = '<p class="action-feature-subject">' + escape(sourceAction.subject) + '</p><p>' + escape(sourceAction.detail) + '</p>';
      target = route('actions/sources');
      label = 'Review source issues';
    } else if (!report.globalHold && report.workspaceCases.length) {
      const workspaces = report.workspaceCases;
      const runs = workspaces.reduce((sum, w) => sum + w.units, 0);
      const records = workspaces.reduce((sum, w) => sum + w.ids.length, 0);
      title = 'Usage awaiting ownership';
      body = '<p class="action-volume"><strong>' + number(runs) + '</strong> runs</p><p>' + counted(records, 'meter record') +
        ' from ' + counted(workspaces.length, 'workspace') + '</p>';
      target = route(workspaces.length === 1 ? 'usage/workspace/' + encodeURIComponent(workspaces[0].id) : 'usage/ownership');
      label = workspaces.length === 1 ? 'Investigate workspace' : 'Investigate workspaces';
    } else {
      const action = actions[0];
      if (!action) return '';
      title = action.group === 'Contracts' ? 'Contract awaiting action' : 'Open finding';
      body = '<p class="action-feature-subject">' + escape(action.subject) + '</p><p>' + escape(action.detail) + '</p>';
      target = action.target;
      label = action.group === 'Contracts' ? 'Open contract' : 'Review evidence';
    }
    return '<section class="action-spotlight" aria-labelledby="actionFocusTitle"><h2 id="actionFocusTitle">' + title + '</h2>' +
      body + '<a class="action-source" href="' + escape(target) + '">' + label + '</a></section>';
  }

  R.filterActionDashboard = function filterActionDashboard(button) {
    const dashboard = button.closest('.action-dashboard');
    const area = button.dataset.actionFilter;
    for (const filter of dashboard.querySelectorAll('[data-action-filter]')) {
      filter.setAttribute('aria-pressed', String(filter === button));
    }
    for (const body of dashboard.querySelectorAll('tbody[data-area]')) {
      body.hidden = area !== 'All' && body.dataset.area !== area;
    }
    const count = dashboard.querySelectorAll('tbody:not([hidden]) tr[data-workstream]').length;
    dashboard.querySelector('.action-queue-title').textContent = area === 'All' ? 'Work queue' : area + ' queue';
    dashboard.querySelector('.action-queue-count').textContent = counted(count, 'open action');
    dashboard.querySelector('.action-table').hidden = count === 0;
    dashboard.querySelector('.action-empty-area').hidden = count !== 0;
  };

  R.actionDashboard = function actionDashboard(model, {intake, approved, changes, reviewFor, rejectedImports = []}) {
    const {conf, report, draft} = model;
    const route = path => '#' + path + '?period=' + encodeURIComponent(conf.month);
    const nameOf = id => model.accounts.get(id)?.AccountName || id;
    const actions = [];
    function add(group, subject, detail, owner, next, target, links = [], followup = null) {
      actions.push({group, subject, detail, owner, next, target, links, followup});
    }
    function addSourceIssues(controls, rejected) {
      const target = route(rejected?.feedId ? 'settings/' + encodeURIComponent(rejected.feedId) : 'settings');
      const context = rejected ? [monthName(rejected.month), rejected.label, 'Import rejected'].filter(Boolean).join(' · ') + '. ' : '';
      for (const rec of R.sourceRecommendations(controls, conf.month)) {
        actions.push({group:rec.group, subject:rec.finding, detail:context + rec.evidence, owner:rec.owner,
          next:rec.next, target, links:[], sourceException:true});
      }
    }
    for (const rejected of rejectedImports) addSourceIssues(rejected.controls, rejected);
    for (const item of intake) {
      const amendment = item.kind === 'amendment';
      add('Contracts', item.name, [nameOf(item.customer), amendment ? 'Amendment awaiting review' : 'New order form'].filter(Boolean).join(' · '),
        'Contract Operations', amendment ? 'Compare the extracted terms with the signed amendment and approve the change.' :
          'Verify the signed terms and import the order form in the contracts feed.',
        route('contracts/' + (amendment ? 'review/' : 'intake/') + encodeURIComponent(item.hash)),
        amendment ? [] : [{route:route('settings/contracts'), label:'Import contract terms'}]);
    }
    const intakeHashes = new Set([...intake, ...approved].map(item => item.hash));
    for (const item of approved) {
      add('Contracts', item.approval.customerName, item.approval.doc.document_id + ' · Approved amendment',
        'Billing Operations', 'Apply the approved terms in NetSuite and refresh the contracts feed with the recorded load date.',
        route('contracts/review/' + encodeURIComponent(item.hash)));
    }
    for (const doc of changes) {
      if (intakeHashes.has(model.terms.get(doc.document_id)?.pdf_sha256)) continue;
      const reviewed = Boolean(reviewFor(doc));
      const loaded = doc.billing_loaded_at && R.timestamp(doc.billing_loaded_at) <= R.timestamp(conf.cutoff);
      const type = doc.document_type === 'amendment' ? 'Amendment' : 'Order form';
      const status = loaded ? 'review due' : reviewed ? 'load pending' : 'review and load pending';
      const action = loaded ? 'Verify the imported terms against the signed document.' : reviewed ?
        'Confirm the terms are loaded in NetSuite and refresh the contracts feed with the load date.' :
        'Review the signed terms and confirm the effective date and rates in NetSuite.';
      add('Contracts', nameOf(doc.salesforce_account_id), doc.document_id + ' · ' + type + ' ' + status,
        reviewed ? 'Billing Operations' : 'Contract Operations', action, route('contracts/' + encodeURIComponent(doc.document_id)));
    }

    if (report.globalHold) {
      addSourceIssues(report.controls);
    } else if (draft) {
      for (const w of report.workspaceCases) {
        add('Usage', 'Unassigned workspace', w.id + ' · ' + w.units.toLocaleString('en-US') + ' runs', 'Product Operations',
          'Verify the customer and effective dates before assigning the runs.', route('usage/workspace/' + encodeURIComponent(w.id)));
      }
      const review = draft.rows.filter(row => row.review && !(report.workspaceCases.length && row.reasons.length === 1 &&
        row.reasons[0] === 'Verify workspace ownership.'));
      if (review.length) {
        add('Billing and close', 'Draft billing discrepancies', review.length + (review.length === 1 ? ' charge' : ' charges') + ' to review',
          'Billing Operations', 'Compare the flagged charges with signed terms and usage before finalizing the bills in NetSuite.', route('billing'));
      }
    } else {
      for (const rec of R.recommendations(report)) {
        const [primary, ...links] = rec.links;
        const detail = [rec.period !== conf.month && monthName(rec.period), rec.workspaceId, rec.finding].filter(Boolean).join(' · ');
        add(rec.group, rec.customer, detail, rec.owner, rec.next, primary.route, links, rec.followupDocument ? rec : null);
      }
    }
    const groups = areas.map(area => {
      const items = actions.filter(a => a.group === area);
      if (!items.length) return '';
      const rows = items.map(a => {
        const followup = a.followup;
        const target = followup ? ' tabindex="-1" data-followup-document="' + escape(followup.followupDocument) +
          '" data-followup-period="' + escape(followup.period) + '"' : a.sourceException ? ' tabindex="-1" data-source-exception' : '';
        return '<tr data-workstream="' + area + '"' + target + '><th scope="row">' + anchor(a.target, a.subject) + '<small>' + escape(a.detail) +
          '</small>' + (followup ? '<small>' + escape(followup.evidence) + '</small>' : '') + '</th><td class="action-owner">' + escape(a.owner) + '</td><td>' + escape(a.next) +
          (a.links.length ? '<div class="action-links">' + a.links.map(link => anchor(link.route, link.label)).join('') + '</div>' : '') + '</td></tr>';
      }).join('');
      return '<tbody data-area="' + area + '"><tr class="action-group"><th scope="rowgroup" colspan="3">' + area + '</th></tr>' + rows + '</tbody>';
    }).join('');
    return '<div class="action-dashboard"><div class="op-heading"><div><h1 tabindex="-1">Actions</h1><p>' +
      escape(monthName(conf.month)) + ' · ' + counted(actions.length, 'open action') +
      '</p></div><p class="action-settings">Slack alerts are off · ' + anchor(route('settings/notifications'), '“Notified Live in Slack” integration planned') + '</p></div>' +
      (actions.length ? '<div class="action-overview">' + workload(actions) + spotlight(report, actions, route) + '</div>' +
        '<section id="actionQueue" aria-labelledby="actionQueueTitle"><div class="action-queue-head" aria-live="polite" aria-atomic="true">' +
        '<h2 id="actionQueueTitle" class="action-queue-title">Work queue</h2><span class="action-queue-count">' + counted(actions.length, 'open action') + '</span></div>' +
        '<table class="action-table" aria-label="Open actions"><thead><tr><th scope="col">Work item</th>' +
        '<th scope="col">Owner</th><th scope="col">Next step</th></tr></thead>' + groups + '</table>' +
        '<p class="action-empty-area" hidden>No open actions in this area.</p></section>' :
        '<section class="action-clear"><h2>No open actions for this period.</h2><p>New contract reviews, usage exceptions and billing findings will appear here as records are imported.</p></section>') +
      '</div>';
  };
})();
