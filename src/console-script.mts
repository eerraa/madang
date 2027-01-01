// The page's larger scripts are written in parts (src/console/<script>/*.js.txt) and served as one file each. A part is one creating
// function with a scope of its own: it is handed what it needs and never sees the variables of another. The last part starts the script.
const PARTS = {
  permissions: ['page', 'permissions'],
  history: ['page', 'history'],
  navigation: ['page', 'navigation'],
  app: [
    'page', 'app/dom', 'app/words', 'app/notice', 'app/http', 'app/reader', 'app/access', 'app/record',
    'app/people', 'app/drafts', 'app/timeline', 'app/recipients', 'app/workers', 'app/tasks', 'app/conversation',
    'app/files', 'app/handover', 'app/compose', 'app/inbox', 'app/participants', 'app/security', 'app/signin', 'app',
  ],
  fleet: [
    'page', 'fleet/dom', 'fleet/words', 'fleet/read', 'fleet/pcs', 'fleet/roomlist', 'fleet/picker', 'fleet/run',
    'fleet/link', 'fleet/manage', 'fleet/closed', 'fleet/rooms', 'fleet/folders', 'fleet/projects', 'fleet/cards',
    'fleet/openrooms', 'fleet/chooser', 'fleet/choices', 'fleet/presets', 'fleet/pairing', 'fleet/phone', 'fleet',
  ],
} as const;

export type Script = keyof typeof PARTS;
export const scripts = Object.keys(PARTS) as Script[];
export const partsOf = (script: Script): readonly string[] => PARTS[script];
export const isScript = (name: string): name is Script => Object.hasOwn(PARTS, name);

/** The bytes served as /console/<script>.js. read gives the text of a part by its name, without `.js.txt`. */
export function assemble(script: Script, read: (part: string) => string): string {
  const start = 'start' + script[0].toUpperCase() + script.slice(1);
  return `(() => {\n'use strict';\n${PARTS[script].map(read).join('\n')}\n${start}();\n})();\n`;
}
