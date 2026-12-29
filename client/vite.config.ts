import { execSync } from 'node:child_process'
import { defineConfig, type Plugin } from 'vite'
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

// The build identity goes into index.html as a <meta> tag, not into the
// JavaScript through `define`.
//
// It used to be a `define`, which put the build date - the current time unless
// KONFIG_DATE is set, and the Makefile sets it to the current time too - into
// the entry chunk. Every lazy chunk imports the entry, so its hash moved with
// it: two builds of an identical tree differed in 98 of 136 asset filenames,
// and every deploy made every operator re-download every page they had already
// cached. index.html is the one file that is never cached long (the console
// server revalidates it by ETag), so the identity lives there, and an
// unchanged chunk now keeps its name across releases.
//
// Escaped by hand rather than returned as a Vite tag descriptor: the tag
// serialiser quotes attribute values with JSON.stringify, which leaves the
// JSON's own double quotes as \" - not an escape HTML recognises.
function escapeAttribute(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
}

function buildIdentity(): Plugin {
  const meta = `<meta name="konfig-build" content="${escapeAttribute(JSON.stringify(buildInfo()))}" />`
  return {
    name: 'konfig-build-identity',
    transformIndexHtml: (html) => html.replace('</head>', `    ${meta}\n  </head>`),
  }
}

export default defineConfig({
  plugins: [react(), tailwindcss(), buildIdentity()],
  resolve: {
    alias: { '@': new URL('./src', import.meta.url).pathname },
  },
  build: {
    rolldownOptions: {
      output: {
        // Vendor code split by how often it changes, not by how big it is.
        //
        // Left to automatic chunking, every library the shell needs landed in
        // one 530 kB index-*.js next to the app's own code, so any console
        // release - a copy fix in the sidebar - changed that file's hash and
        // every operator re-downloaded react-dom along with it. React, the
        // router and the query client move on their own release cadence (and
        // through the dependency-bump PRs), so each gets a chunk whose hash
        // only moves when that library does.
        //
        // The shell-only groups are tagged `$initial`: they capture only what
        // the entry statically needs. Without the tag the radix group would
        // also swallow every primitive a lazy page uses (select, tabs,
        // popover...) and drag them onto the first paint of every page.
        //
        // Priority matters because includeDependenciesRecursively is on by
        // default: a group pulls in its captured modules' dependencies, so
        // react has to be claimed first or the router chunk would take it, and
        // every `$initial` group has to run before the lazy charts group.
        //
        // Measured on the build this went in with: the entry file went from
        // 524 kB to 54 kB, and the first-load set (entry plus its static
        // imports) from 626 kB / 197 kB gzip to 528 kB / 167 kB gzip, most of
        // that from the sign-in form leaving it (app/public-routes.tsx).
        codeSplitting: {
          groups: [
            {
              name: 'react',
              test: /node_modules[\\/](react|react-dom|scheduler)[\\/]/,
              priority: 50,
            },
            {
              name: 'router',
              test: /node_modules[\\/]@tanstack[\\/](react-router|router-core|history|store|react-store)[\\/]/,
              priority: 40,
            },
            {
              name: 'query',
              test: /node_modules[\\/]@tanstack[\\/](query-core|react-query)[\\/]/,
              priority: 40,
            },
            {
              name: 'radix',
              test: /node_modules[\\/](@radix-ui|radix-ui|@floating-ui|react-remove-scroll[^\\/]*|react-style-singleton|use-callback-ref|use-sidecar|aria-hidden|get-nonce)[\\/]/,
              tags: ['$initial'],
              priority: 35,
            },
            // Whatever else the shell needs from node_modules (sonner,
            // tailwind-merge, cva, the icons in the sidebar). Small, slow-moving.
            {
              name: 'vendor',
              test: /node_modules[\\/]/,
              tags: ['$initial'],
              priority: 30,
            },
            // recharts and the d3/redux stack under it are ~310 kB minified that
            // only the dashboard renders. Split out so the dashboard's own
            // chunk is the dashboard, and a dashboard change does not re-ship
            // recharts. It sits below every `$initial` group on purpose: recharts
            // depends on clsx, which the shell uses too, and a charts group that
            // ran first would claim clsx through its dependencies and make the
            // entry chunk import all of recharts to get a class-name joiner.
            {
              name: 'charts',
              test: /node_modules[\\/](recharts|d3-[^\\/]+|victory-vendor|internmap|@reduxjs[\\/]toolkit|redux|react-redux|reselect|immer|es-toolkit|decimal\.js-light|eventemitter3)[\\/]/,
              priority: 20,
            },
          ],
        },
      },
    },
  },
  // usePolling: inotify events don't cross the Docker bind mount on macOS, so
  // poll the filesystem to keep HMR working inside the container.
  server: { port: 5173, watch: { usePolling: true } },
  test: {
    // src/__audit__ holds the layout harness and its per-page render scripts.
    // They are named *.audit.test.tsx so vitest can run them on demand - they
    // need its resolver and its TSX transform - but they are not tests: they
    // assert nothing and their only output is an .html file for a WebKit
    // render. Left in the default run they inflate the suite count, and a
    // half-written one turns `npx vitest run` red for everybody, which is the
    // command this repo uses as its gate.
    //
    // Keyed on AUDIT_OUT, which is the variable the harness reads for its
    // output directory and which the documented invocation already sets:
    //
    //   AUDIT_OUT=$OUT npx vitest run src/__audit__/<name>.audit.test.tsx
    //
    // So the render scripts run when somebody is asking for a render, and are
    // invisible to the plain `npx vitest run` gate otherwise. A blanket
    // `exclude` was the first attempt and is wrong: vitest applies it even to a
    // file named explicitly on the command line, so the render silently wrote
    // nothing.
    exclude: process.env.AUDIT_OUT
      ? ['**/node_modules/**', '**/dist/**']
      : ['**/node_modules/**', '**/dist/**', 'src/__audit__/**'],
  },
})
