import { readdir, readFile } from 'node:fs/promises';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const extension = fileURLToPath(new URL('../apps/extension/', import.meta.url));

async function checkDirectory(directory) {
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) {
      await checkDirectory(path);
    } else if (entry.name.endsWith('.js')) {
      // Keep the vaccine rule table together so its order can be reviewed.
      const limit =
        path === join(extension, 'panorama-agent-rules.js') ? 1250 : 600;
      const source = await readFile(path, 'utf8');
      const lines = source.trimEnd().split('\n').length;
      if (lines > limit) {
        console.error(
          `${relative(extension, path)} has ${lines} lines (limit ${limit}).`
        );
        process.exitCode = 1;
      }
    }
  }
}

await checkDirectory(extension);
