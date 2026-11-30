import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig, loadEnv, normalizePath, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import { DEMO_USERS } from './src/data/mockUsers';

function checkSupabaseBundle(): Plugin {
  const demoCredentials = DEMO_USERS.flatMap(({ email, password }) => [email, password]);
  return {
    name: 'check-supabase-bundle',
    apply: 'build',
    generateBundle(_options, bundle) {
      for (const chunk of Object.values(bundle)) {
        if (chunk.type === 'chunk' && Object.keys(chunk.modules).some(id =>
          /\/(?:services\/authService|data\/mockUsers)\.ts$/.test(normalizePath(id)))) {
          this.error(`Local auth was included in Supabase chunk ${chunk.fileName}.`);
        }
      }
    },
    writeBundle({ dir }) {
      if (!dir) this.error('Cannot check the Supabase build without an output directory.');
      for (const entry of readdirSync(dir, { recursive: true })) {
        if (!/\.[cm]?js$/.test(entry)) continue;
        const asset = readFileSync(join(dir, entry), 'utf8');
        if (demoCredentials.some(credential => asset.includes(credential))) {
          this.error(`A demo credential was found in Supabase asset ${entry}.`);
        }
      }
    },
  };
}

export default defineConfig(({ command, mode }) => {
  const { VITE_DATA_MODE } = loadEnv(mode, process.cwd(), 'VITE_DATA_MODE');
  // Vitest covers both providers in the same run. Serve and build use the selected app mode.
  const isolateAuth = VITE_DATA_MODE === 'supabase' && (command === 'build' || process.env.VITEST !== 'true');
  return {
    plugins: [react(), ...(isolateAuth ? [checkSupabaseBundle()] : [])],
    resolve: {
      alias: isolateAuth ? [{
        find: /^(?:.*\/)?authService(?:\.ts)?$/,
        replacement: normalizePath(fileURLToPath(new URL('./src/services/localAuthUnavailable.ts', import.meta.url))),
      }] : [],
    },
  };
});
