// The catalog contains public names and IDs only. A PC sends folders separately for open projects.
import { z } from 'zod';
import { ignoredProjectFolder, portableName } from '../portable-name.mts';
import { JOB } from '../mail/core';
import { displayRoomName } from '../rooms/rooms';
import { workRegistration } from '../work/interop-common';
import { MODES } from './policy';
import { publicId as id, publicName as name, shownText as display } from './public-format.mts';

const hash = z.string().regex(/^[a-f0-9]{64}$/);
const model = z.string().regex(/^(?:[a-zA-Z0-9][a-zA-Z0-9._:/@+-]{0,119})?$/);
const effort = z.enum(['', 'off', 'none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra', 'persistent']);
const code = z.string().regex(/^\d{8}$/);
const unique = (items: { id: string }[]) => new Set(items.map(x => x.id)).size === items.length;
const provider = z.strictObject({
  id, name, host: z.enum(['codex', 'claude', 'agy', 'pi']), available: z.boolean(),
  models: z.array(model).max(64), efforts: z.array(effort).max(10), model, effort,
  defaultModel: model.optional(), fork: z.boolean().optional(),
  modelEfforts: z.record(model, z.array(effort).max(10)).optional(),
}).refine(p => (!p.effort || p.efforts.includes(p.effort)) &&
  (p.host === 'codex' || !p.efforts.includes('persistent')) &&
  (!p.defaultModel || p.models.includes(p.defaultModel)) &&
  Object.entries(p.modelEfforts ?? {}).every(([m, levels]) =>
    m && p.models.includes(m) && levels.every(l => l && p.efforts.includes(l))));
const catalogSchema = z.strictObject({
  // What the agents of this PC may do, in all of its projects. The PC itself enforces it as well.
  hostId: id, name, permission: z.enum(MODES), providers: z.array(provider).max(16).refine(unique),
  projects: z.array(z.strictObject({ id, name })).max(201).refine(unique)
    .refine(items => items.length <= 200 || items.some(p => p.id === 'pc-workspace')),
  // Rooms in which the PC cannot work now, because its own record of them is damaged.
  unreadable: z.array(z.string().regex(JOB)).max(200).optional(),
});
export type Catalog = z.infer<typeof catalogSchema>;
const enrollment = { hostId: id, name, hash };
export const hostAdmin = [
  z.strictObject({ op: z.literal('host'), ...enrollment }),
  z.strictObject({ op: z.literal('host-disable'), hostId: id }),
  z.strictObject({ op: z.literal('host-status'), hostId: id }),
] as const;
export const requestPair = z.strictObject({ ...enrollment, code });
export const acceptPair = z.strictObject({ hostId: id, code });
const folder = z.strictObject({ id, name });
const folderReply = z.strictObject({
  requestId: z.uuid(), folders: z.array(folder).max(200).refine(unique),
  truncated: z.boolean(), unavailable: z.boolean().optional(),
});
export type FolderReply = z.infer<typeof folderReply>;
export const folders = z.strictObject({ hostId: id, parentId: id.optional() });
// A single portable path component. The PC independently resolves the parent
// and validates this name again immediately before making the directory.
const childName = z.string().max(80).refine(s => portableName(s) && !ignoredProjectFolder.test(s));
export const createFolder = z.strictObject({ hostId: id, parentId: id, name: childName, requestId: z.uuid() });
const folderError = z.enum(['invalid', 'unavailable', 'exists', 'failed']);
const createdFolder = z.union([
  z.strictObject({ requestId: z.uuid(), folder: z.strictObject({ id, name: childName }) }),
  z.strictObject({ requestId: z.uuid(), error: folderError }),
]);
export type FolderResult = { folder: z.infer<typeof folder> } | { error: z.infer<typeof folderError> | 'expired' };
export const syncHost = z.strictObject({
  workRegistration: workRegistration.optional(),
  hostId: id, catalog: catalogSchema.optional(), folderReply: folderReply.optional(),
  createdFolder: createdFolder.optional(),
  projectPaths: z.array(z.strictObject({ id, folder:z.string().min(1).max(4096)
    .regex(/^(?:[A-Za-z]:[\\/]|\\\\|\/)/).refine(path => !/["\p{Cc}\p{Cf}]/u.test(path)) })).max(400).refine(unique).optional(),
  folderAvailability: z.array(z.strictObject({ id, available: z.boolean(), name: name.optional() })).max(200).refine(unique).optional(),
});
const roomName = z.string().trim().min(1).max(60).pipe(display).transform(displayRoomName);
export const roomProject = z.strictObject({hostId:id, projectId:id});
export const project = roomProject.extend({
  roomName: roomName.optional(), requestId: z.uuid().optional(), restore:z.literal(true).optional(),
}).refine(p => !p.roomName || !!p.requestId);
// Display aliases never become folder names or paths on the PC.
const projectLabel = z.string().min(1).max(120).refine(s => !!s.trim() && !/[\p{Cc}\p{Cf}]/u.test(s));
const projectEdit = roomProject.extend({expectedName:projectLabel,revision:hash});
export const projectChange = z.discriminatedUnion('action', [
  roomProject.extend({action:z.literal('inspect')}),
  projectEdit.extend({action:z.literal('rename'),name:projectLabel.transform(s => displayRoomName(s.normalize('NFC')))}),
  projectEdit.extend({action:z.literal('reopen')}),
  projectEdit.extend({action:z.enum(['close','delete']),force:z.boolean().optional()}),
]);
const job = z.string().regex(JOB);
export const roomChange = z.discriminatedUnion('action', [
  z.strictObject({action:z.literal('inspect'), job}),
  z.strictObject({action:z.literal('close'), job, expectedName:roomName, revision:z.int().nonnegative(), force:z.boolean().optional()}),
  z.strictObject({action:z.literal('delete'), job, expectedName:roomName, revision:z.int().nonnegative(),
    expectedState:z.enum(['open','closed']), force:z.boolean().optional()}),
  z.strictObject({action:z.literal('reopen'), job, expectedName:roomName}),
  z.strictObject({action:z.literal('rename'), job, expectedName:roomName, name:roomName}),
  // For a room a lead made on the command line.
  roomProject.extend({action:z.literal('connect'), job, name:roomName}),
  z.strictObject({action:z.literal('disconnect'), job}),
]);
const presetList = z.array(z.strictObject({ id, name: display, hostId: id, providerId: id, model, effort })).max(64).refine(unique);
export const presets = z.strictObject({
  presets: presetList,
  // The list the edit started from: another window may have saved meanwhile.
  before: presetList.optional(),
});
export const selection = z.strictObject({ target: z.string().regex(/^[a-z][a-z0-9_-]{0,39}$/), model, effort });
