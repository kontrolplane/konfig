import { execSync } from 'node:child_process'
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'

// What this console was built from, stamped into the bundle so the running app
// can say whether it agrees with the controlplane it is talking to. The
// controlplane already answers GET /version; this is the other half of that
// comparison.
//
// The environment wins, because a Docker build has no git history to read: the
// image build passes KONFIG_VERSION/KONFIG_COMMIT the same way the Makefile
// passes -ldflags to the Go binaries. Reading git is the local-development
// fallback, and it is wrapped because a checkout without git (a source tarball,
// a shallow copy) must not fail the build over a version string.
function gitOutput(command: string): string {
  try {
    return execSync(command, { stdio: ['ignore', 'pipe', 'ignore'] })
      .toString()
      .trim()
  } catch {
    return ''
  }
}

function buildInfo() {
  const commit = process.env.KONFIG_COMMIT || gitOutput('git rev-parse HEAD') || 'unknown'
  const modified = process.env.KONFIG_COMMIT ? false : gitOutput('git status --porcelain') !== ''

  return {
    // "dev" is not a placeholder to be tidied away later: it is what tells the
    // skew check there is nothing to compare, which is what keeps a development
    // stack from warning on every page load.
    version: process.env.KONFIG_VERSION || 'dev',
    commit,
    date: process.env.KONFIG_DATE || new Date().toISOString(),
    modified,
  }
}

export default defineConfig({
  plugins: [react(), tailwindcss()],
  define: {
    __KONFIG_BUILD__: JSON.stringify(buildInfo()),
  },
  resolve: {
    alias: { '@': new URL('./src', import.meta.url).pathname },
  },
  // usePolling: inotify events don't cross the Docker bind mount on macOS, so
  // poll the filesystem to keep HMR working inside the container.
  server: { port: 5173, watch: { usePolling: true } },
})
