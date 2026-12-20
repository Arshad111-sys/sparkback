import { createInterface } from 'node:readline/promises';
import { setTimeout as sleep } from 'node:timers/promises';
import type { Firestore } from 'firebase-admin/firestore';
import { readArchive } from '../archive.js';
import { loadConfig, type Options } from '../config.js';
import { connect } from '../firebase.js';
import { fieldsForWrite } from '../serializer.js';
import { count, documents, type Entry, type StoredCollection } from '../tree.js';
import { logger, withSpinner, type Progress } from '../utils/logger.js';
import { namesSchema } from '../utils/paths.js';

export const BATCH_SIZE = 450;
// Leave headroom for protobuf metadata and field masks on large writes.
const BATCH_BYTES = 6 * 1024 * 1024;
const RETRIES = 3;
const transient = new Set([
  '4',
  '8',
  '10',
  '13',
  '14',
  'DEADLINE_EXCEEDED',
  'RESOURCE_EXHAUSTED',
  'ABORTED',
  'INTERNAL',
  'UNAVAILABLE',
]);

interface RestoreOptions extends Options {
  dryRun?: boolean;
  merge?: boolean;
  yes?: boolean;
}

export function selectRoots(roots: StoredCollection[], names?: string[]): StoredCollection[] {
  if (!names?.length) return roots;
  if (!namesSchema.safeParse(names).success)
    throw new Error('Expected unique root collection IDs.');
  const missing = names.filter((name) => !roots.some((r) => r.id === name));
  if (missing.length) throw new Error('Missing from backup: ' + missing.join(', '));
  return roots.filter((root) => names.includes(root.id));
}

function transientError(error: unknown) {
  if (!(error && typeof error === 'object' && 'code' in error)) return false;
  const code = String(error.code).toUpperCase().replaceAll('-', '_');
  return transient.has(code);
}

/** Bound both the operation count and estimated payload. A single document is never split. */
export function* batches(entries: Iterable<Entry>): Generator<Entry[]> {
  let batch: Entry[] = [];
  let bytes = 0;
  for (const entry of entries) {
    const estimate = Buffer.byteLength(JSON.stringify(entry)) + 256;
    if (batch.length && (batch.length >= BATCH_SIZE || bytes + estimate > BATCH_BYTES)) {
      yield batch;
      batch = [];
      bytes = 0;
    }
    batch.push(entry);
    bytes += estimate;
  }
  if (batch.length) yield batch;
}

/** Rebuild failed batches. Replaying a set of literal values is idempotent. */
export async function writeDocuments(
  db: Firestore,
  entries: Iterable<Entry>,
  merge = false,
  update: Progress = () => {},
  pause: (ms: number) => Promise<void> = sleep,
): Promise<number> {
  let committed = 0;
  async function commit(group: Entry[]): Promise<void> {
    for (let attempt = 0; ; attempt++) {
      const batch = db.batch();
      for (const entry of group) {
        const ref = db.doc(entry.path);
        const fields = fieldsForWrite(entry.fields, db);
        if (merge) batch.set(ref, fields, { merge: true });
        else batch.set(ref, fields);
      }
      try {
        await batch.commit();
        committed += group.length;
        update(`Committed ${committed} documents`);
        return;
      } catch (error) {
        if (
          group.length > 1 &&
          error instanceof Error &&
          /(?:request|message|payload).*(?:too large|larger than|max(?:imum)? .*size|exceeds.*size)/i.test(
            error.message,
          )
        ) {
          const middle = Math.floor(group.length / 2);
          await commit(group.slice(0, middle));
          await commit(group.slice(middle));
          return;
        }
        if (!transientError(error) || attempt >= RETRIES) throw error;
        update(`Retrying batch (${attempt + 1}/${RETRIES})`);
        await pause(250 * 2 ** attempt + Math.floor(Math.random() * 100));
      }
    }
  }
  try {
    for (const group of batches(entries)) await commit(group);
    return committed;
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unknown write failure';
    throw new Error(
      `Restore stopped after ${committed} confirmed writes. Earlier batches remain committed. ${message}`,
      { cause: error },
    );
  }
}

async function confirm(projectId: string): Promise<boolean> {
  if (!process.stdin.isTTY || !process.stdout.isTTY)
    throw new Error('Live restore requires an interactive terminal or explicit --yes.');
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    return (
      (await rl.question(`Type the target project ID "${projectId}" to confirm > `)).trim() ===
      projectId
    );
  } finally {
    rl.close();
  }
}

/** Fully validate and count before opening a connection, prompting or committing. */
export async function restore(directory: string, options: RestoreOptions): Promise<void> {
  const archive = await withSpinner('Validating backup', () => readArchive(directory));
  const roots = selectRoots(archive.roots, options.collections);
  const totals = count(roots);
  logger.info(options.dryRun ? 'Dry run • no Firestore connection or writes' : 'Restore plan');
  logger.table([
    ['Source', archive.manifest.projectId],
    ['Mode', options.merge ? 'Merge fields' : 'Overwrite matching documents'],
    ['Collections', totals.totalCollections],
    ['Documents', totals.totalDocuments],
  ]);
  if (options.dryRun || !totals.totalDocuments) return;
  const config = await loadConfig(options);
  const connection = await connect(config, options.emulator);
  try {
    const { emulatorHost, projectId, db } = connection;
    logger.table([
      ['Destination', projectId],
      ['Endpoint', emulatorHost ?? 'LIVE FIRESTORE'],
    ]);
    if (!emulatorHost && !options.yes && !(await confirm(projectId))) {
      throw new Error('Restore cancelled. No writes were made.');
    }
    const written = await withSpinner('Restoring documents', (update) =>
      writeDocuments(db, documents(roots), options.merge, update),
    );
    logger.info(`Restored ${written} documents.`);
  } finally {
    await connection.close();
  }
}
