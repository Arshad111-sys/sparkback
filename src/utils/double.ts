import type { Firestore } from 'firebase-admin/firestore';

/**
 * The Node SDK auto-converts safe whole numbers to int64. The SDK's scalar
 * protocol can carry an explicit double through WriteBatch.set, including
 * nested arrays and merge masks. Keep this compatibility hook isolated and
 * check the installed encoder before every use. Fail closed on SDK changes.
 */
export function doubleForWrite(db: Firestore, value: number): object {
  const scalar = Object.defineProperty({}, 'toProto', { value: () => ({ doubleValue: value }) });
  const client = db as unknown as {
    _serializer?: { encodeValue?: (data: object) => { doubleValue?: number } | undefined };
  };
  const encoded = client._serializer?.encodeValue?.(scalar);
  if (!Object.is(encoded?.doubleValue, value)) {
    throw new Error(
      'Installed Firestore SDK cannot preserve integer-valued doubles. Restore stopped to avoid changing their type.',
    );
  }
  return scalar;
}
