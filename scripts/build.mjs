// Only the files listed here are ever published. Everything else in the repo stays private to the build.
import { cp, mkdir, rm } from 'node:fs/promises';

const PUBLIC_FILES = ['index.html', 'og-image.jpg'];

await rm('dist', { recursive: true, force: true });
await mkdir('dist');
for (const f of PUBLIC_FILES) await cp(f, `dist/${f}`);
console.log('Published:', PUBLIC_FILES.join(', '));
