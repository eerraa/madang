// The IDs and names a PC publishes. Its paths, account homes and process arguments never leave it.
import { z } from 'zod';

/** Of a PC, of a project on it or of one of its agents. */
export const publicId = z.string().regex(/^[a-z][a-z0-9_-]{0,31}$/);
/** One line without anything invisible in it. */
export const shownText = z.string().min(1).max(100).refine(s => !!s.trim() && !/[\p{Cc}\p{Cf}]/u.test(s));
/** The same, and never a path. */
export const publicName = shownText.refine(s => !/[\\/]/.test(s));
