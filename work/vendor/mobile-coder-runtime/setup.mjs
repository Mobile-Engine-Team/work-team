import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { installMobileCoderDependencies } from './install-dependencies.mjs';

process.exitCode = installMobileCoderDependencies({ cwd: dirname(fileURLToPath(import.meta.url)) });
