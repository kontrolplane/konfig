import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'

export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: { '@': new URL('./src', import.meta.url).pathname },
  },
  // usePolling: inotify events don't cross the Docker bind mount on macOS, so
  // poll the filesystem to keep HMR working inside the container.
  server: { port: 5173, watch: { usePolling: true } },
})
