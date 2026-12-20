import { z } from 'zod';
import { validateFields, type EncodedMap } from './serializer.js';
import { idSchema } from './utils/paths.js';

export interface StoredDocument {
  id: string;
  /** Null represents a missing ancestor, distinct from an existing empty document. */
  fields: EncodedMap | null;
  __subcollections__: StoredCollection[];
}

export interface StoredCollection {
  id: string;
  documents: StoredDocument[];
}

const collectionShape = z.strictObject({ id: idSchema, documents: z.array(z.unknown()) });
const documentShape = z.strictObject({
  id: idSchema,
  fields: z.unknown(),
  __subcollections__: z.array(z.unknown()),
});

function uniqueId(seen: Set<string>, id: string) {
  if (seen.has(id)) throw new Error(`Duplicate Firestore ID "${id}" in backup.`);
  seen.add(id);
}

/** Parse every branch before any write. IDs stay separate from untrusted document fields. */
export function parseCollection(raw: unknown, depth = 0): StoredCollection {
  if (depth > 100) throw new Error('Subcollection depth exceeds the Firestore limit.');
  const result = collectionShape.safeParse(raw);
  if (!result.success) throw new Error('Invalid collection record.');
  const { id, documents } = result.data;
  const seen = new Set<string>();
  return {
    id,
    documents: documents.map((rawDoc) => {
      const record = documentShape.safeParse(rawDoc);
      if (!record.success) throw new Error(`Invalid document record in ${id}.`);
      const { id: docId, fields, __subcollections__ } = record.data;
      uniqueId(seen, docId);
      if (fields !== null) validateFields(fields);
      const children = new Set<string>();
      return {
        id: docId,
        fields,
        __subcollections__: __subcollections__.map((child) => {
          const collection = parseCollection(child, depth + 1);
          uniqueId(children, collection.id);
          return collection;
        }),
      };
    }),
  };
}

export interface Entry {
  path: string;
  fields: EncodedMap;
}

/** Walk the tree without treating changes to children as edits to their parents. */
export function* documents(roots: StoredCollection[], prefix = ''): Generator<Entry> {
  for (const root of roots) {
    for (const doc of root.documents) {
      const path = prefix + root.id + '/' + doc.id;
      if (doc.fields !== null) yield { path, fields: doc.fields };
      yield* documents(doc.__subcollections__, path + '/');
    }
  }
}

export interface Counts {
  totalCollections: number;
  totalDocuments: number;
}

export function count(roots: StoredCollection[]): Counts {
  const totals = { totalCollections: 0, totalDocuments: 0 };
  function visit(collection: StoredCollection) {
    totals.totalCollections++;
    for (const document of collection.documents) {
      if (document.fields !== null) totals.totalDocuments++;
      document.__subcollections__.forEach(visit);
    }
  }
  roots.forEach(visit);
  return totals;
}
