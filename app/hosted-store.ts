interface BlobRef {size: number; chunks: string[]}
interface FileRef extends BlobRef {
  $billingReplay: 'file';
  name: string;
  type: string;
  lastModified: number;
}
interface RecordEntry {store: string; key: string; value?: unknown}
interface RecordPage {version: number; entries: RecordEntry[]; next: string | null}
interface Table {
  get(key: string): Promise<unknown>;
  getAll(): Promise<unknown[]>;
  getAllKeys(): Promise<string[]>;
  put(value: unknown, key: string): void;
  add(value: unknown, key: string): void;
}
type Transaction<T> = (table: (store: string) => Table) => T | Promise<T>;
type Mode = 'readonly' | 'readwrite';

class WorkspaceError extends Error {
  constructor(message: string, readonly status: number) { super(message); }
}

function hostedStore() {
  const tag = '$billingReplay';
  const chunkSize = 512 * 1024;
  const savedFiles = new WeakMap<object, FileRef>();
  const recentChunks = new Map<string, Blob>();
  const periodKey = 'billing-replay.selected-period';
  let cachedBytes = 0;

  async function request(url: string, options: RequestInit = {}) {
    const response = await fetch(url, {credentials: 'omit', cache: 'no-store', ...options});
    if (response.ok) return response;
    const detail = await response.json().catch(() => ({}));
    throw new WorkspaceError(response.status === 409 ? 'The shared workspace changed. Reload and review the latest version.' :
      detail?.error || 'The shared workspace could not complete this request.', response.status);
  }

  function keepChunk(hash: string, blob: Blob) {
    if (recentChunks.has(hash)) return;
    recentChunks.set(hash, blob);
    cachedBytes += blob.size;
    while (cachedBytes > 16 * 1024 * 1024) {
      const oldest = recentChunks.keys().next();
      if (oldest.done) break;
      cachedBytes -= recentChunks.get(oldest.value)!.size;
      recentChunks.delete(oldest.value);
    }
  }

  async function saveBytes(blob: Blob): Promise<BlobRef> {
    const chunks: string[] = [];
    for (let offset = 0; offset < blob.size; offset += chunkSize) {
      const bytes = await blob.slice(offset, offset + chunkSize).arrayBuffer();
      const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
      const hash = Array.from(digest, n => n.toString(16).padStart(2, '0')).join('');
      if (!recentChunks.has(hash)) {
        await request('/api/blob?hash=' + hash, {method: 'PUT', body: bytes, headers: {'Content-Type': 'application/octet-stream'}});
        keepChunk(hash, new Blob([bytes]));
      }
      chunks.push(hash);
    }
    return {size: blob.size, chunks};
  }

  async function readBytes(ref: BlobRef) {
    if (!Number.isSafeInteger(ref.size) || ref.size < 0 || !Array.isArray(ref.chunks) ||
        ref.chunks.length !== Math.ceil(ref.size / chunkSize)) throw Error('The evidence file has an invalid size.');
    const parts: Blob[] = [];
    for (const hash of ref.chunks) {
      if (!/^[0-9a-f]{64}$/.test(hash)) throw Error('An evidence file has an invalid storage reference.');
      let data = recentChunks.get(hash);
      if (!data) {
        data = await (await request('/api/blob?hash=' + hash)).blob();
        keepChunk(hash, data);
      }
      parts.push(data);
    }
    const blob = new Blob(parts);
    if (blob.size !== ref.size) throw Error('The stored evidence file is incomplete.');
    return blob;
  }

  async function encode(value: unknown): Promise<unknown> {
    if (value === null || typeof value !== 'object') return value;
    const existing = savedFiles.get(value);
    if (existing) return existing;
    if (value instanceof Blob) {
      const file = value as Blob & Partial<Pick<File, 'name' | 'lastModified'>>;
      const ref: FileRef = {$billingReplay: 'file', name: file.name ?? '', type: file.type,
        lastModified: file.lastModified ?? 0, ...await saveBytes(file)};
      savedFiles.set(value, ref);
      return ref;
    }
    if (Array.isArray(value)) return Promise.all(value.map(encode));
    const entries: [string, unknown][] = [];
    for (const [key, item] of value instanceof Map ? value : Object.entries(value)) entries.push([key, await encode(item)]);
    if (value instanceof Map) return {[tag]: 'map', entries};
    return Object.hasOwn(value, tag) ? {[tag]: 'object', entries} : Object.fromEntries(entries);
  }

  async function decode(value: unknown): Promise<unknown> {
    if (value === null || typeof value !== 'object') return value;
    if (Array.isArray(value)) return Promise.all(value.map(decode));
    const record = value as Record<string, unknown>;
    if (record[tag] === 'json' || record[tag] === 'file') {
      const ref = record as unknown as FileRef;
      if (record[tag] === 'json') return decode(JSON.parse(await (await readBytes(ref)).text()));
      // Keep PDFs lazy: opening a schedule only needs the file metadata.
      const file = Object.freeze({name: ref.name, type: ref.type, size: ref.size, lastModified: ref.lastModified,
        arrayBuffer: async () => (await readBytes(ref)).arrayBuffer()});
      savedFiles.set(file, ref);
      return file;
    }
    const wrapped = record[tag] === 'map' || record[tag] === 'object';
    const incoming = wrapped ? record.entries : Object.entries(record);
    if (!Array.isArray(incoming)) throw Error('The shared workspace contains an invalid record.');
    const entries: [string, unknown][] = [];
    for (const [key, item] of incoming) entries.push([key, await decode(item)]);
    return record[tag] === 'map' ? new Map(entries) : Object.fromEntries(entries);
  }

  async function runTransaction<T>(names: string[], mode: Mode, work: Transaction<T>): Promise<T> {
    let version: number | undefined;
    const changes = new Map<string, RecordEntry>();
    async function read(store: string, key?: string, keysOnly = false) {
      const query = new URLSearchParams({store});
      if (key !== undefined) query.set('key', key);
      if (keysOnly) query.set('keysOnly', '1');
      const rows: RecordEntry[] = [];
      let cursor: string | null = null;
      do {
        if (version !== undefined) query.set('version', String(version));
        if (cursor) query.set('cursor', cursor);
        const page: RecordPage = await (await request('/api/workspace?' + query)).json();
        if (version !== undefined && version !== page.version) {
          throw new WorkspaceError('The shared workspace changed. Reload and try again.', 409);
        }
        version = page.version;
        rows.push(...page.entries);
        cursor = page.next;
      } while (cursor);
      return rows;
    }
    function table(store: string): Table {
      if (!names.includes(store)) throw Error('Store outside the active transaction.');
      const id = (key: string) => JSON.stringify([store, key]);
      function put(value: unknown, key: string) {
        if (mode !== 'readwrite') throw Error('This workspace transaction is read-only.');
        changes.set(id(key), {store, key, value});
      }
      return {
        async get(key) {
          const changed = changes.get(id(key));
          if (changed) return changed.value;
          const [row] = await read(store, key);
          return row ? decode(row.value) : undefined;
        },
        async getAll() {
          const items = new Map<string, unknown>();
          for (const row of await read(store)) items.set(row.key, await decode(row.value));
          for (const item of changes.values()) if (item.store === store) items.set(item.key, item.value);
          return [...items.values()];
        },
        async getAllKeys() {
          const keys = new Set((await read(store, undefined, true)).map(row => row.key));
          for (const item of changes.values()) if (item.store === store) keys.add(item.key);
          return [...keys];
        },
        put, add: put
      };
    }
    const result = await work(table);
    if (!changes.size) return result;
    if (version === undefined) await read('settings', 'period', true);
    const writes: RecordEntry[] = [];
    for (const item of changes.values()) {
      let value = await encode(item.value);
      const bytes = new TextEncoder().encode(JSON.stringify(value));
      if (bytes.length > 192 * 1024) value = {[tag]: 'json', ...await saveBytes(new Blob([bytes]))};
      writes.push({...item, value});
    }
    await request('/api/workspace', {method: 'POST', headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({version, changes: writes})});
    return result;
  }

  async function transaction<T>(names: string[], mode: Mode, work: Transaction<T>) {
    try { return await runTransaction(names, mode, work); }
    catch (error) {
      if (mode === 'readonly' && error instanceof WorkspaceError && error.status === 409) return runTransaction(names, mode, work);
      throw error;
    }
  }
  function preferredPeriod() { try { return sessionStorage.getItem(periodKey); } catch { return null; } }
  function rememberPeriod(month: string) { try { sessionStorage.setItem(periodKey, month); } catch {} }
  function evidenceURL(file: object, page = 1) {
    const ref = savedFiles.get(file);
    if (!ref) return '';
    const query = new URLSearchParams({size: String(ref.size), chunks: ref.chunks.join(','), page: String(page)});
    return '/evidence#' + query;
  }
  return {transaction, preferredPeriod, rememberPeriod, evidenceURL, readBytes};
}

if (/^https?:$/.test(location.protocol)) {
  const runtime = globalThis as unknown as {Replay?: {hostedStore?: ReturnType<typeof hostedStore>}};
  (runtime.Replay ??= {}).hostedStore = hostedStore();
}
