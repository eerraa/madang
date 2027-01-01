import { CORE_SCHEMA } from './schema';
import { DOT_SCHEMA } from './dot-schema';
import { WORK_SCHEMA, WORK_INTEROP_SCHEMA } from './work-schema';
import { CONSOLE_SCHEMA } from './console-schema';
import { AUTH_SCHEMA } from './auth-schema.mts';
import type { MailService } from '../mailbox';

/** Goes up with every change of the tables, so that a store without them is refused at the start and not in the middle of a task. */
export const STORE_VERSION = 4;

/** An empty store gets every table at once. Any other is opened as it is, and only if this server made it. */
export function openStorage(s: MailService) {
  const known = s.sql.exec('PRAGMA table_info(state)').toArray().length;
  if (known) {
    if (s.get('schema') !== String(STORE_VERSION)) throw new Error(`Unsupported Madang store. Another version of Madang made it: go back to that version, or set up a new server. Expected version ${STORE_VERSION}.`);
    return;
  }
  s.ctx.storage.transactionSync(() => {
    // Durable Object metadata is internal.
    if (s.sql.exec(`SELECT 1 FROM sqlite_master WHERE type='table' AND name NOT GLOB 'sqlite_*' AND name NOT GLOB '_cf_*' LIMIT 1`).toArray().length)
      throw new Error('Unsupported Madang store. It has tables but no version.');
    for (const schema of [CORE_SCHEMA, DOT_SCHEMA, WORK_SCHEMA, WORK_INTEROP_SCHEMA, CONSOLE_SCHEMA, AUTH_SCHEMA]) s.sql.exec(schema);
    s.set('schema', STORE_VERSION);
  });
}
