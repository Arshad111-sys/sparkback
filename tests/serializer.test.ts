import { describe, expect, it, afterAll } from 'vitest';
import {
  Firestore,
  GeoPoint,
  Timestamp,
  FieldValue,
  DocumentReference,
} from 'firebase-admin/firestore';
import { serialize, deserialize, validateFields, fieldsForWrite } from '../src/serializer.js';

const source = new Firestore({ projectId: 'demo-source', host: '127.0.0.1:8787', ssl: false });
const target = new Firestore({ projectId: 'demo-target', host: '127.0.0.1:8787', ssl: false });
afterAll(async () => {
  await Promise.all([source.terminate(), target.terminate()]);
});

function roundTrip(value: unknown) {
  return deserialize(JSON.parse(JSON.stringify(serialize(value))), target);
}

describe('lossless field codec', () => {
  it('distinguishes whole doubles from int64 with useBigInt and fails closed on an incompatible encoder', () => {
    const fields = serialize({ mixed: [3, 3n, -0] }, true);
    expect(fields).toEqual({
      mixed: [
        { __type__: 'Double', value: 3 },
        { __type__: 'Integer', value: '3' },
        { __type__: 'Number', value: '-0' },
      ],
    });
    validateFields(fields);
    expect(deserialize(fields)).toStrictEqual({ mixed: [3, 3n, -0] });
    expect(() => fieldsForWrite(fields, {} as Firestore)).toThrow('cannot preserve');
    expect(() => fieldsForWrite(fields, target)).not.toThrow();
  });
  it('preserves nanosecond precision, including dates before epoch', () => {
    const date = new Timestamp(-12345, 987654321);
    expect(serialize(date)).toEqual({
      __type__: 'Timestamp',
      seconds: -12345,
      nanoseconds: 987654321,
    });
    const restored = roundTrip(date);
    expect(restored).toBeInstanceOf(Timestamp);
    expect(restored).toEqual(date);
  });
  it('restores GeoPoints with their prototype', () => {
    const point = new GeoPoint(-37.8123, 144.9631);
    expect(serialize(point)).toEqual({
      __type__: 'GeoPoint',
      latitude: -37.8123,
      longitude: 144.9631,
    });
    expect(roundTrip(point)).toBeInstanceOf(GeoPoint);
    expect(roundTrip(point)).toEqual(point);
  });
  it('rebinds references to the destination without fetching them', () => {
    const path = 'orgs/abc/teams/123';
    const ref = source.doc(path);
    expect(serialize(ref)).toEqual({ __type__: 'DocumentReference', path });
    expect(() => deserialize(serialize(ref))).toThrow('Firestore instance');
    const restored = roundTrip(ref);
    expect(restored).toBeInstanceOf(DocumentReference);
    expect((restored as DocumentReference).isEqual(target.doc(path))).toBe(true);
    expect((restored as DocumentReference).firestore).toBe(target);
  });
  it('serializes bytes using only the visible slice, including zero bytes', () => {
    for (const value of [
      Buffer.from([0, 1, 255]),
      new Uint8Array([5, 0, 1, 255, 7]).subarray(1, 4),
    ]) {
      expect(serialize(value)).toEqual({ __type__: 'Bytes', base64: 'AAH/' });
      expect(roundTrip(value)).toEqual(Buffer.from([0, 1, 255]));
    }
    expect(roundTrip(new Uint8Array())).toEqual(Buffer.alloc(0));
  });
  it('preserves scalars, empty containers, 64-bit boundaries and special doubles', () => {
    const fields = {
      str: '🌱\n本',
      yes: true,
      no: false,
      nil: null,
      empty: {},
      emptyList: [],
      numbers: [
        0,
        -0,
        -3.14,
        42,
        NaN,
        Infinity,
        -Infinity,
        1e90,
        0n,
        9223372036854775807n,
        -9223372036854775808n,
      ],
    };
    expect(roundTrip(fields)).toStrictEqual(fields);
    expect(() => serialize(2n ** 63n)).toThrow('64-bit');
  });
  it('preserves vector values', () => {
    const vector = FieldValue.vector([0.123, -2.5, 0]);
    expect(roundTrip(vector)).toEqual(vector);
  });
  it('round trips deeply nested maps and arrays containing SDK values', () => {
    let value: unknown = {
      time: new Timestamp(42, 123),
      bytes: Buffer.from('hello'),
      point: new GeoPoint(90, -180),
    };
    for (let n = 0; n < 9; n++) value = { level: n, children: [value, null] };
    expect(roundTrip(value)).toStrictEqual(value);
  });
  it('escapes maps with tag and metadata collisions, including own __proto__ keys', () => {
    const object = JSON.parse(
      '{"__type__":"Map","fields":{"__type__":"Bytes","base64":"QQ=="},"__proto__":{"safe":true},"__subcollections__":[1],"constructor":"field"}',
    );
    const encoded = serialize(object);
    validateFields(encoded);
    expect(roundTrip(object)).toStrictEqual(object);
    expect(Object.hasOwn(roundTrip(object) as object, '__proto__')).toBe(true);
    expect({}).not.toHaveProperty('safe');
  });
  it.each([
    { __type__: 'Timestamp', seconds: 0, nanoseconds: 1e9 },
    { __type__: 'Timestamp', seconds: 1.2, nanoseconds: 0 },
    { __type__: 'GeoPoint', latitude: 91, longitude: 0 },
    { __type__: 'DocumentReference', path: 'users/q/notes' },
    { __type__: 'DocumentReference', path: 'users//notes/q' },
    { __type__: 'Bytes', base64: 'invalid!!' },
    { __type__: 'Bytes', base64: '', extra: 42 },
    { __type__: 'Integer', value: '9223372036854775808' },
    { __type__: 'Map', fields: [] },
    { __type__: 'Surprise' },
  ])('rejects malformed tag %#', (value) => {
    expect(() => validateFields({ nested: [value] })).toThrow(/tag/);
  });
  it('fails on unsupported values instead of silently dropping data', () => {
    expect(() => serialize({ x: undefined })).toThrow('Unsupported');
    expect(() => serialize(new Set())).toThrow('Unsupported');
    expect(() => validateFields([])).toThrow('map');
  });
});
