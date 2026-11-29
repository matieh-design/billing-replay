import './navigation';
import './input';
import './controls';
import './close';
import './prebill';
import './actions';
import './reconciliation-sort';
import './view';
import './journal-template';
import './journal-workbook';
import './pipelines';
import './hosted-store';
import './workspace-store';
import './amendments';
import './amendment-review';
import './process-findings';
import './summary';
import './action-dashboard';
import { mountWorkspace } from './operations.js';
import { PublishedCloseMissing, readPublishedClose, type PublishedClose } from './published';

interface WorkspaceStore {
  setPublishedSeed(close: PublishedClose): void;
}

async function openWorkspace() {
  const published = new URLSearchParams(location.search).get('snapshot') === 'published';
  const { Replay } = globalThis as unknown as {Replay: WorkspaceStore};
  try {
    Replay.setPublishedSeed(await readPublishedClose());
  } catch (error) {
    if (published || !(error instanceof PublishedCloseMissing)) throw error;
  }
  mountWorkspace();
}

openWorkspace().catch(error => {
  const view = document.getElementById('workspace')!;
  const heading = document.createElement('h1');
  heading.textContent = 'Workspace unavailable';
  const message = document.createElement('p');
  message.textContent = error instanceof Error ? error.message : 'The service period could not be loaded.';
  const retry = document.createElement('button');
  retry.type = 'button';
  retry.textContent = 'Retry connection';
  retry.addEventListener('click', () => location.reload());
  view.replaceChildren(heading, message, retry);
});
