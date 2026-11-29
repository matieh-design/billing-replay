const sections = ['summary', 'actions', 'contracts', 'usage', 'billing', 'close', 'settings'] as const;
type Section = typeof sections[number];

export function readWorkspaceRoute(hash: string) {
  const path = hash.split('?')[0];
  const canonical = path.replace(/^#billing\/actions$/, '#billing')
    .replace(/^#(?:connections|overview\/sources)(?=$|\/)/, '#settings')
    .replace(/^#billing\/close(?=$|\/)/, '#close')
    .replace(/^#usage\/daily$/, '#usage/accounts')
    .replace(/^#close\/followups(?=$|\/)/, '#actions/followups')
    .replace(/^#close\/controls$/, '#actions/sources')
    .replace(/^#close\/balances$/, '#close/journal')
    .replace(/^#(?:summary\/operations|close\/actions)(?:\/.*)?$/, '#actions')
    .replace(/^#overview$/, '#summary');
  const [name, detail = '', sub = '', panel = ''] = canonical.slice(1).split('/').map(segment => {
    try { return decodeURIComponent(segment); } catch { return ''; }
  });
  const section = sections.find(item => item === name) ?? 'summary';
  return {section: section as Section, detail, sub, panel, hash: canonical + hash.slice(path.length)};
}
