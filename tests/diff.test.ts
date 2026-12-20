import { describe, expect, it } from 'vitest';
import { diffCollections } from '../src/commands/diff.js';
import { doc, root } from './fixtures.js';

describe('document diff', () => {
  it('reports subcollection changes separately at each full path', () => {
    const before = [
      root(
        'users',
        doc('a', { name: 'A' }, root('posts', doc('gone'), doc('p', { title: 'A' }))),
        doc('b', {}, root('posts', doc('p', { title: 'A' }))),
      ),
      root('v1', doc('old')),
    ];
    const after = [
      root(
        'users',
        doc('a', { name: 'A' }, root('posts', doc('new'), doc('p', { title: 'B' }))),
        doc('b', {}, root('posts', doc('p', { title: 'A' }))),
      ),
      root('v2', doc('new')),
    ];
    expect(diffCollections(before, after)).toEqual({
      summary: { added: 2, removed: 2, modified: 1 },
      collections: [
        {
          collection: 'users/a/posts',
          added: ['users/a/posts/new'],
          removed: ['users/a/posts/gone'],
          modified: ['users/a/posts/p'],
        },
        { collection: 'v1', added: [], removed: ['v1/old'], modified: [] },
        { collection: 'v2', added: ['v2/new'], removed: [], modified: [] },
      ],
    });
  });
  it('ignores key and document order but compares array order and tagged values', () => {
    const a = [
      root(
        'r',
        doc('a', { m: { x: 1, y: true } }),
        doc('b', { v: [1, 2] }),
        doc('c', { v: { __type__: 'Bytes', base64: 'AQ==' } }),
      ),
    ];
    const b = [
      root(
        'r',
        doc('b', { v: [2, 1] }),
        doc('c', { v: { __type__: 'Bytes', base64: 'Ag==' } }),
        doc('a', { m: { y: true, x: 1 } }),
      ),
    ];
    expect(diffCollections(a, b).collections[0]?.modified).toEqual(['r/b', 'r/c']);
    expect(diffCollections(a, a)).toEqual({
      summary: { added: 0, removed: 0, modified: 0 },
      collections: [],
    });
  });
  it('skips missing ancestors and distinguishes an empty, existing parent', () => {
    const parent = root('a', doc('ghost', null, root('c', doc('grandchild'))));
    const real = root('a', doc('ghost', {}, root('c', doc('grandchild'))));
    expect(diffCollections([parent], [real]).collections[0]?.added).toEqual(['a/ghost']);
    expect(diffCollections([parent], []).collections[0]?.removed).toEqual(['a/ghost/c/grandchild']);
    expect(diffCollections([], []).summary).toEqual({ added: 0, removed: 0, modified: 0 });
  });
});
