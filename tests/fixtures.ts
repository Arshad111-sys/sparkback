import type { EncodedMap } from '../src/serializer.js';
import type { StoredCollection, StoredDocument } from '../src/tree.js';

export function doc(
  id: string,
  fields: EncodedMap | null = {},
  ...children: StoredCollection[]
): StoredDocument {
  return { id, fields, __subcollections__: children };
}

export function root(id: string, ...documents: StoredDocument[]): StoredCollection {
  return { id, documents };
}

export const example = [
  root(
    'users',
    doc('alice', { name: 'Alice' }, root('posts', doc('p1', { title: 'First' }))),
    doc('missing', null, root('notes', doc('n1', { active: true }))),
  ),
  root('settings', doc('theme', { dark: true })),
];
