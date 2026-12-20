import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import {
  applicationDefault,
  cert,
  deleteApp,
  initializeApp,
  type Credential,
} from 'firebase-admin/app';
import { Firestore, getFirestore } from 'firebase-admin/firestore';
import { z } from 'zod';
import { projectSchema, type Config } from './config.js';

const accountSchema = z.object({
  project_id: projectSchema,
  client_email: z.email(),
  private_key: z.string().min(1),
});

export interface Connection {
  db: Firestore;
  projectId: string;
  emulatorHost?: string;
  close(): Promise<void>;
}

/** Resolve the real endpoint before deciding whether a live write needs consent. */
export function emulatorEndpoint(requested: boolean, env = process.env): string | undefined {
  const host = env.FIRESTORE_EMULATOR_HOST ?? (requested ? '127.0.0.1:8080' : undefined);
  if (host === undefined) return;
  const match = /^(?:[a-zA-Z0-9._-]+|\[[a-fA-F0-9:]+\]):(\d{1,5})$/.exec(host);
  if (!match || Number(match[1]) < 1 || Number(match[1]) > 65535)
    throw new Error(
      'FIRESTORE_EMULATOR_HOST must be a host:port without a URL scheme, e.g. 127.0.0.1:8080.',
    );
  return host;
}

async function credentials(config: Config): Promise<{ credential: Credential; projectId: string }> {
  const file = config.serviceAccount ?? process.env.GOOGLE_APPLICATION_CREDENTIALS;
  if (file) {
    const path = resolve(file);
    let text: string;
    try {
      text = await readFile(path, 'utf8');
    } catch {
      throw new Error(`Cannot read credentials at ${path}. Check --key and file permissions.`);
    }
    let raw: unknown;
    try {
      raw = JSON.parse(text.replace(/^\uFEFF/, ''));
    } catch {
      throw new Error(`Invalid JSON in credentials file ${path}.`);
    }
    const parsed = accountSchema.safeParse(raw);
    if (parsed.success) {
      const account = parsed.data;
      try {
        const credential = cert({
          projectId: account.project_id,
          clientEmail: account.client_email,
          privateKey: account.private_key,
        });
        return { credential, projectId: config.projectId ?? account.project_id };
      } catch {
        throw new Error(
          `Invalid service account private key in ${path}. Use the original JSON key.`,
        );
      }
    }
    // Permit non-key ADC formats only through Google's standard environment variable.
    const adc = z.object({
      type: z.enum(['authorized_user', 'external_account', 'impersonated_service_account']),
    });
    if (config.serviceAccount || !adc.safeParse(raw).success) {
      throw new Error(
        `Invalid service account at ${path}. Expected project_id, client_email and private_key.`,
      );
    }
  }
  if (!config.projectId) {
    throw new Error(
      'No Firebase project selected. Supply --key, set GOOGLE_APPLICATION_CREDENTIALS, or use --project with Application Default Credentials. For local tests, use --emulator.',
    );
  }
  return { credential: applicationDefault(), projectId: config.projectId };
}

/** Emulator mode never opens a key file or falls back to a production endpoint. */
export async function connect(config: Config, emulator = false): Promise<Connection> {
  const emulatorHost = emulatorEndpoint(emulator);
  if (emulatorHost) {
    const projectId = config.projectId ?? 'demo-sparkback';
    const db = new Firestore({ projectId, host: emulatorHost, ssl: false, useBigInt: true });
    return { db, projectId, emulatorHost, close: () => db.terminate() };
  }
  const options = await credentials(config);
  const app = initializeApp(options, 'sparkback-' + randomUUID());
  try {
    const db = getFirestore(app);
    db.settings({ useBigInt: true });
    return {
      db,
      projectId: options.projectId,
      async close() {
        try {
          await db.terminate();
        } finally {
          await deleteApp(app);
        }
      },
    };
  } catch (error) {
    await deleteApp(app);
    throw error;
  }
}
