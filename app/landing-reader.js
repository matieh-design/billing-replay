(() => {
  'use strict';
  const reader = document.querySelector('[data-proof-reader]');
  if (!reader) return;
  const list = reader.querySelector('.proof-tabs');
  const tabs = Array.from(list.querySelectorAll('a[href^="#"]'));
  const panels = tabs.map(link => document.getElementById(link.hash.slice(1)));
  if (!tabs.length || panels.some(panel => !panel || !reader.contains(panel))) return;

  function select(index, fromInput = false) {
    tabs.forEach((tab, i) => {
      const active = i === index;
      tab.setAttribute('aria-selected', String(active));
      tab.tabIndex = active ? 0 : -1;
      panels[i].hidden = !active;
    });
    if (fromInput) {
      tabs[index].focus({preventScroll: true});
      history.replaceState(history.state, '', tabs[index].hash);
    }
  }

  list.setAttribute('role', 'tablist');
  tabs.forEach((tab, i) => {
    const panel = panels[i];
    tab.setAttribute('role', 'tab');
    tab.setAttribute('aria-controls', panel.id);
    panel.setAttribute('role', 'tabpanel');
    panel.setAttribute('aria-labelledby', tab.id);
    panel.tabIndex = 0;
    tab.addEventListener('click', event => {
      if (event.button !== 0 || event.ctrlKey || event.altKey || event.metaKey || event.shiftKey) return;
      event.preventDefault();
      select(i, true);
    });
    tab.addEventListener('keydown', event => {
      const targets = {ArrowRight: (i + 1) % tabs.length, ArrowLeft: (i + tabs.length - 1) % tabs.length, Home: 0, End: tabs.length - 1, ' ': i};
      if (!Object.hasOwn(targets, event.key) || event.ctrlKey || event.altKey || event.metaKey || event.shiftKey) return;
      event.preventDefault();
      select(targets[event.key], true);
    });
  });
  const indexFromHash = () => tabs.findIndex(tab => tab.hash === location.hash);
  select(Math.max(0, indexFromHash()));
  function openLinkedPanel() {
    const index = indexFromHash();
    if (index < 0) return;
    select(index);
    panels[index].focus({preventScroll:true});
    reader.scrollIntoView({block:'start'});
  }
  if (indexFromHash() >= 0) requestAnimationFrame(openLinkedPanel);
  window.addEventListener('hashchange', openLinkedPanel);
})();
