import { lstat, mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { z } from 'zod';
import { projectSchema } from './config.js';
import { count, parseCollection, type StoredCollection } from './tree.js';
import { collectionFile, idSchema, sha256 } from './utils/paths.js';

const digest = z.string().regex(/^[a-f0-9]{64}$/);
const amount = z.int().nonnegative();
const rootSchema = z.strictObject({
  id: idSchema,
  file: z.string(),
  bytes: amount,
  totalCollections: amount,
  totalDocuments: amount,
  checksum: digest,
});
const metadataSchema = z.strictObject({
  schemaVersion: z.literal(1),
  timestamp: z.iso.datetime(),
  projectId: projectSchema,
  totalCollections: amount,
  totalDocuments: amount,
  collections: z.array(rootSchema),
});
export const manifestSchema = metadataSchema.extend({ checksum: digest });
export type Manifest = z.infer<typeof manifestSchema>;

export interface Archive {
  roots: StoredCollection[];
  manifest: Manifest;
  bytes: number;
}

function json(data: unknown, pretty: boolean): string {
  return JSON.stringify(data, null, pretty ? 2 : undefined) + '\n';
}

/** Hash compact metadata in schema order. Each root digest covers its exact UTF-8 file bytes. */
function manifestDigest(metadata: z.infer<typeof metadataSchema>): string {
  return sha256(JSON.stringify(metadataSchema.parse(metadata)));
}

async function prepareDirectory(dir: string) {
  await mkdir(dir, { recursive: true, mode: 0o700 });
  if (!(await lstat(dir)).isDirectory() || (await readdir(dir)).length > 0)
    throw new Error(`Backup directory must be new or empty: ${dir}`);
  await mkdir(join(dir, 'collections'), { mode: 0o700 });
}

/** Write the manifest last. Interrupted exports can never pass as complete backups. */
export async function saveArchive(
  directory: string,
  projectId: string,
  source: AsyncIterable<StoredCollection> | Iterable<StoredCollection>,
  pretty = false,
  started = new Date(),
): Promise<Manifest> {
  const dir = resolve(directory);
  await prepareDirectory(dir);
  const collections: Manifest['collections'] = [];
  const exclusive = { flag: 'wx', mode: 0o600 };
  let totalCollections = 0,
    totalDocuments = 0;
  for await (const root of source) {
    const file = collectionFile(idSchema.parse(root.id));
    const data = json(root, pretty);
    const totals = count([root]);
    totalCollections += totals.totalCollections;
    totalDocuments += totals.totalDocuments;
    await writeFile(join(dir, file), data, exclusive);
    collections.push({
      id: root.id,
      file,
      bytes: Buffer.byteLength(data),
      ...totals,
      checksum: sha256(data),
    });
  }
  const metadata = metadataSchema.parse({
    schemaVersion: 1,
    timestamp: started.toISOString(),
    projectId,
    totalCollections,
    totalDocuments,
    collections,
  });
  const manifest = { ...metadata, checksum: manifestDigest(metadata) };
  await writeFile(join(dir, 'manifest.json'), json(manifest, true), exclusive);
  return manifest;
}

async function loadFile(file: string) {
  const info = await lstat(file).catch(() => undefined);
  if (!info?.isFile()) throw new Error(`Missing or unsafe backup file: ${file}`);
  return readFile(file);
}

function parseJson(data: Buffer, name: string): unknown {
  try {
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(data));
  } catch {
    throw new Error(`Invalid JSON in ${name}. The backup may be incomplete.`);
  }
}

/** Hold the verified data in memory so restore never reopens files after consent. */
export async function readArchive(directory: string): Promise<Archive> {
  const dir = resolve(directory);
  const raw = await loadFile(join(dir, 'manifest.json'));
  const parsed = manifestSchema.safeParse(parseJson(raw, 'manifest.json'));
  if (!parsed.success)
    throw new Error('Invalid manifest.json or unsupported schema version. Expected SparkBack v1.');
  const manifest = parsed.data;
  const { checksum, ...metadata } = manifest;
  if (manifestDigest(metadata) !== checksum)
    throw new Error('Manifest checksum mismatch. Check backup integrity.');
  const folder = await lstat(join(dir, 'collections')).catch(() => undefined);
  if (!folder?.isDirectory()) throw new Error('Missing or unsafe collections directory.');
  let bytes = raw.length;
  const roots: StoredCollection[] = [];
  const seen = new Set<string>();
  for (const entry of manifest.collections) {
    // Never open a path supplied directly by a manifest.
    const name = collectionFile(entry.id);
    if (name !== entry.file || seen.has(name))
      throw new Error('Invalid or duplicate collection file.');
    seen.add(name);
    const data = await loadFile(join(dir, name));
    if (data.length !== entry.bytes || sha256(data) !== entry.checksum)
      throw new Error(`Checksum mismatch in ${name}.`);
    bytes += data.length;
    const root = parseCollection(parseJson(data, name));
    const totals = count([root]);
    if (
      root.id !== entry.id ||
      totals.totalCollections !== entry.totalCollections ||
      totals.totalDocuments !== entry.totalDocuments
    )
      throw new Error(`Collection name or counts disagree with the manifest for ${name}.`);
    roots.push(root);
  }
  const totals = count(roots);
  if (
    totals.totalCollections !== manifest.totalCollections ||
    totals.totalDocuments !== manifest.totalDocuments
  )
    throw new Error('Manifest totals disagree with backup contents.');
  return { manifest, roots, bytes };
}
