import { createHash } from 'node:crypto';
import { z } from 'zod';

/** IDs are single Firestore path components, never local file paths. */
export const idSchema = z
  .string()
  .min(1)
  .refine(
    (s) =>
      s !== '.' &&
      s !== '..' &&
      !s.includes('/') &&
      !/^__[\s\S]*__$/.test(s) &&
      Buffer.byteLength(s) <= 1500 &&
      Buffer.from(s).toString() === s,
    'Expected a single valid Firestore ID (at most 1500 UTF-8 bytes)',
  );

export const namesSchema = z
  .array(idSchema)
  .refine((names) => new Set(names).size === names.length, 'Collection names must be unique');

export function isDocumentPath(path: string): boolean {
  const ids = path.split('/');
  return ids.length > 0 && ids.length % 2 === 0 && ids.every((s) => idSchema.safeParse(s).success);
}

export function sha256(data: string | Buffer): string {
  return createHash('sha256').update(data).digest('hex');
}

/** Keep simple names readable. Hash anything that might collide on a case-insensitive
 * filesystem or be interpreted as a device, separator, stream or special path. */
export function collectionFile(id: string): string {
  const portable = /^[a-z0-9_-]{1,80}$/.test(id) && !/^(con|prn|aux|nul|com\d|lpt\d)$/.test(id);
  return 'collections/' + (portable ? id : '@' + sha256(id)) + '.json';
}

export interface Selection {
  collections?: string[];
  exclude?: string[];
}

export function selected(name: string, filter: Selection): boolean {
  return (
    (!filter.collections?.length || filter.collections.includes(name)) &&
    !filter.exclude?.includes(name)
  );
}
