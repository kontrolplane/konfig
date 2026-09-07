// Overridden per deployment (a mounted file, an init container, whatever serves
// the bundle). Left empty here so the console falls back to VITE_API_URL and
// then to the local controlplane, which is what a `npm run dev` wants.
window.__KONFIG_CONFIG__ = {}
