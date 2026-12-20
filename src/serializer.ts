import { VectorValue } from '@google-cloud/firestore';
import {
  DocumentReference,
  FieldValue,
  GeoPoint,
  Timestamp,
  type Firestore,
  type DocumentData,
} from 'firebase-admin/firestore';
import { z } from 'zod';
import { isDocumentPath } from './utils/paths.js';
import { doubleForWrite } from './utils/double.js';

export type Encoded = string | number | boolean | null | Encoded[] | EncodedMap;
export interface EncodedMap {
  [name: string]: Encoded;
}

const special = { NaN: NaN, Infinity: Infinity, '-Infinity': -Infinity, '-0': -0 };
const exceptional = z.enum(['NaN', 'Infinity', '-Infinity', '-0']);
const integer = z
  .string()
  .regex(/^(0|-?[1-9]\d{0,18})$/)
  .refine((v) => {
    if (v.length > 20 || !/^-?\d+$/.test(v)) return false;
    const n = BigInt(v);
    return BigInt.asIntN(64, n) === n;
  });
const tagged = z.discriminatedUnion('__type__', [
  z.strictObject({
    __type__: z.literal('Timestamp'),
    seconds: z.int().min(-62135596800).max(253402300799),
    nanoseconds: z.int().min(0).max(999999999),
  }),
  z.strictObject({
    __type__: z.literal('GeoPoint'),
    latitude: z.number().min(-90).max(90),
    longitude: z.number().min(-180).max(180),
  }),
  z.strictObject({
    __type__: z.literal('DocumentReference'),
    path: z.string().refine(isDocumentPath),
  }),
  z.strictObject({
    __type__: z.literal('Bytes'),
    base64: z.string().refine((s) => Buffer.from(s, 'base64').toString('base64') === s),
  }),
  z.strictObject({ __type__: z.literal('Integer'), value: integer }),
  z.strictObject({ __type__: z.literal('Double'), value: z.int() }),
  z.strictObject({ __type__: z.literal('Number'), value: exceptional }),
  z.strictObject({
    __type__: z.literal('Vector'),
    values: z.array(z.union([z.number(), exceptional])).max(2048),
  }),
  z.strictObject({ __type__: z.literal('Map'), fields: z.custom<Record<string, unknown>>(isMap) }),
]);

function isMap(value: unknown): value is Record<string, unknown> {
  return (
    typeof value === 'object' &&
    value !== null &&
    (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null)
  );
}

function numeric(n: number): number | string {
  if (Object.is(n, -0)) return '-0';
  return Number.isFinite(n) ? n : String(n);
}

/**
 * Encode before JSON.stringify can invoke SDK-specific toJSON methods.
 * With useBigInt enabled all SDK integers are bigints, so a whole JS number
 * represents a Firestore double and needs its wire type recorded explicitly.
 */
export function serialize(value: unknown, useBigInt = false): Encoded {
  if (value === null || typeof value === 'boolean' || typeof value === 'string') return value;
  if (typeof value === 'number') {
    const n = numeric(value);
    if (useBigInt && typeof n === 'number' && Number.isSafeInteger(n)) {
      return { __type__: 'Double', value: n };
    }
    return typeof n === 'number' ? n : { __type__: 'Number', value: n };
  }
  if (typeof value === 'bigint') {
    if (BigInt.asIntN(64, value) !== value)
      throw new Error('Integer outside the signed 64-bit range.');
    return { __type__: 'Integer', value: String(value) };
  }
  if (value instanceof Timestamp)
    return { __type__: 'Timestamp', seconds: value.seconds, nanoseconds: value.nanoseconds };
  if (value instanceof GeoPoint)
    return { __type__: 'GeoPoint', latitude: value.latitude, longitude: value.longitude };
  if (value instanceof DocumentReference)
    return { __type__: 'DocumentReference', path: value.path };
  if (value instanceof Uint8Array)
    return { __type__: 'Bytes', base64: Buffer.from(value).toString('base64') };
  if (value instanceof VectorValue)
    return { __type__: 'Vector', values: value.toArray().map(numeric) };
  if (Array.isArray(value)) return value.map((v) => serialize(v, useBigInt));
  if (isMap(value)) {
    const fields = Object.fromEntries(
      Object.entries(value).map(([k, v]) => [k, serialize(v, useBigInt)]),
    );
    // Escape tag collisions, including user maps which look exactly like a tag.
    return Object.hasOwn(value, '__type__') ? { __type__: 'Map', fields } : fields;
  }
  throw new Error('Unsupported Firestore value. Refusing to discard data.');
}

interface Resolver {
  reference(path: string): unknown;
  double?(value: number): object;
}

function mapFields(
  fields: Record<string, unknown>,
  resolve: Resolver,
  depth: number,
): DocumentData {
  return Object.fromEntries(
    Object.entries(fields).map(([k, v]) => {
      if (Buffer.byteLength(k) > 1500) throw new Error('Invalid field name length.');
      return [k, decode(v, resolve, depth + 1)];
    }),
  );
}

function decode(value: unknown, resolve: Resolver, depth: number): unknown {
  if (depth > 32) throw new Error('Invalid Firestore value nesting depth.');
  if (
    value === null ||
    typeof value === 'string' ||
    typeof value === 'boolean' ||
    (typeof value === 'number' && Number.isFinite(value))
  )
    return value;
  if (Array.isArray(value)) return value.map((v) => decode(v, resolve, depth + 1));
  if (!isMap(value)) throw new Error('Invalid serialized Firestore value.');
  if (!Object.hasOwn(value, '__type__')) return mapFields(value, resolve, depth);
  const parsed = tagged.safeParse(value);
  if (!parsed.success) throw new Error('Invalid or unknown Firestore type tag.');
  const tag = parsed.data;
  switch (tag.__type__) {
    case 'Timestamp':
      return new Timestamp(tag.seconds, tag.nanoseconds);
    case 'GeoPoint':
      return new GeoPoint(tag.latitude, tag.longitude);
    case 'DocumentReference':
      return resolve.reference(tag.path);
    case 'Bytes':
      return Buffer.from(tag.base64, 'base64');
    case 'Integer':
      return BigInt(tag.value);
    case 'Double':
      return resolve.double?.(tag.value) ?? tag.value;
    case 'Number':
      return special[tag.value];
    case 'Vector':
      return FieldValue.vector(tag.values.map((n) => (typeof n === 'string' ? special[n] : n)));
    case 'Map':
      return mapFields(tag.fields, resolve, depth);
  }
}

/** References are relative to the destination database. No reads are performed. */
export function deserialize(value: unknown, db?: Pick<Firestore, 'doc'>): unknown {
  return decode(
    value,
    {
      reference: (path) => {
        if (!db)
          throw new Error('A Firestore instance is required to restore document references.');
        return db.doc(path);
      },
    },
    0,
  );
}

/** Validate an entire document, including reference paths, without initializing an SDK client. */
export function validateFields(value: unknown): asserts value is EncodedMap {
  if (!isMap(value) || (Object.hasOwn(value, '__type__') && value.__type__ !== 'Map')) {
    throw new Error('Document fields must be a map.');
  }
  decode(value, { reference: () => null }, 0);
}

/** Decode a verified map for WriteBatch, preserving explicitly typed doubles. */
export function fieldsForWrite(fields: EncodedMap, db: Firestore): DocumentData {
  return decode(
    fields,
    { reference: (path) => db.doc(path), double: (n) => doubleForWrite(db, n) },
    0,
  ) as DocumentData;
}
