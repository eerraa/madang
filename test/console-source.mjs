// The work console's files as the Worker serves them: a script written in parts is put together by the same function, so a stub
// serves, and a check of the text reads, exactly those bytes.
import {existsSync, readFileSync} from 'node:fs';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';

const home = join(import.meta.dirname, '..');
/** name: a file of src/console, such as app.js.txt. root: a checkout, also one from before the scripts had parts. */
export async function consoleFiles(root = home) {
  const file = name => readFileSync(join(root, 'src', 'console', name), 'utf8');
  const module = join(root, 'src', 'console-script.mts');
  if (!existsSync(module)) return file;
  const {assemble, isScript} = await import(pathToFileURL(module));
  return name => {
    const script = name.replace(/\.js\.txt$/, '');
    return script !== name && isScript(script) ? assemble(script, part => file(part + '.js.txt')) : file(name);
  };
}
export const read = await consoleFiles();

/** One part as the script gets it: its creating function, without the rest of the page. */
export const creator = part => new Function(`'use strict';\n${readFileSync(join(home, 'src', 'console', part + '.js.txt'), 'utf8')}
return create${part.split('/').at(-1).replace(/^./, c => c.toUpperCase())};`)();
