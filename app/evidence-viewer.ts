import './navigation';
import './hosted-store';

interface EvidenceStore {
  readBytes(ref: {size: number; chunks: string[]}): Promise<Blob>;
}

const frame = document.querySelector<HTMLIFrameElement>('#sourcePDF')!;
const status = document.getElementById('evidenceStatus')!;
let currentURL: string | undefined;

function clearDocument() {
  if (currentURL) URL.revokeObjectURL(currentURL);
  currentURL = undefined;
  frame.removeAttribute('src');
  frame.hidden = true;
  status.hidden = false;
}

async function openDocument() {
  const store = (globalThis as unknown as {Replay?: {hostedStore?: EvidenceStore}}).Replay?.hostedStore;
  if (!store) throw new Error('Open the hosted workspace to view this PDF.');
  const params = new URLSearchParams(location.hash.slice(1));
  const size = Number(params.get('size'));
  const chunks = params.get('chunks')?.split(',');
  if (!Number.isSafeInteger(size) || size <= 0 || !chunks?.length) throw new Error('This evidence link is incomplete.');
  const data = await store.readBytes({size, chunks});
  const page = Math.max(1, Number.parseInt(params.get('page') ?? '1', 10) || 1);
  currentURL = URL.createObjectURL(new Blob([data], {type: 'application/pdf'}));
  frame.src = currentURL + '#page=' + page;
  frame.hidden = false;
  status.hidden = true;
}

window.addEventListener('pagehide', clearDocument);
window.addEventListener('pageshow', event => { if (event.persisted) location.reload(); });
openDocument().catch(error => {
  clearDocument();
  status.textContent = error instanceof Error ? error.message : 'Unable to load the PDF.';
});
