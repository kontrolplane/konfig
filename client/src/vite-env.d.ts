interface ImportMetaEnv {
  readonly VITE_API_URL?: string
}

interface ImportMeta {
  readonly env: ImportMetaEnv
}

declare module '*.css'
// The stylesheet as text, for the assertions in index.css.test.ts. Read through
// Vite rather than node:fs so the test needs no @types/node.
declare module '*.css?raw' {
  const src: string
  export default src
}
declare module '*.png' {
  const src: string
  export default src
}

// Vite strips the `?raw` query before resolving, and hands back the file's text.
// Used for the brand's logo masters, which are authored in `fill="currentColor"`
// so one file serves both inks - an <img> cannot inherit currentColor, and a
// filter cannot turn white into navy.
declare module '*.svg?raw' {
  const src: string
  export default src
}
