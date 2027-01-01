// Persistent user state is independent of the executable and the working
// directory. Resolve paths without initializing anything on import or status.
import { lstatSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';

export const dataRoot = () => join(homedir(), '.madang');
export const hostHome = () => resolve(process.env.MADANG_HOST_HOME || join(dataRoot(), 'host'));
export const serverHome = () => resolve(process.env.MADANG_SERVER_HOME || join(dataRoot(), 'server'));
export const clientHome = () => resolve(process.env.MADANG_HOME || join(dataRoot(), 'client'));

// Windows opens no file and starts no program at a path of more than 259 characters. So many are left there for the folder of
// a server and for the program's own, next to the longest path below them that a server needs.
const left = (...path) => process.platform === 'win32' ? 260 - join('x', ...path).length : Infinity;
export const PATH_LIMIT = {
  server: left('storage', 'kv', 'miniflare-KVNamespaceObject', '0'.repeat(64) + '.sqlite-journal'),
  program: left('node_modules', '@cloudflare', 'workerd-windows-64', 'bin', 'workerd.exe'),
};

export class DataHomeError extends Error {}

function directory(path) {
  const entry = lstatSync(path, { throwIfNoEntry: false });
  if (!entry) return false;
  if (!entry.isDirectory() || entry.isSymbolicLink())
    throw new DataHomeError('Madang needs a regular data folder, not a file or link: ' + path);
  return true;
}

function contains(parent, child) {
  const rel = relative(parent, child);
  return !isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + sep);
}

/** The Host's folder for a program that is about to start there: a regular folder of this user, apart from the program. */
export function startHostHome(program) {
  const target = hostHome(), app = realpathSync.native(program);
  if (process.env.MADANG_HOST_HOME) {
    // An update replaces the program folder, and the owner's key would go with it. Setup refuses such a folder as well.
    if ([resolve(program), app].some(folder => contains(folder, target)))
      throw new DataHomeError('MADANG_HOST_HOME must name a folder outside the Madang program: ' + app);
    return target;
  }
  const root = join(realpathSync.native(homedir()), '.madang');
  if (contains(root, app) || contains(app, root))
    throw new DataHomeError('Extract Madang outside its user data folder: ' + root);
  if (directory(dataRoot()) && relative(realpathSync.native(dataRoot()), root))
    throw new DataHomeError('Check the location of ' + dataRoot());
  directory(target);
  return target;
}
