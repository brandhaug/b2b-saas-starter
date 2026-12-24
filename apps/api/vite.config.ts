import { defineConfig } from 'vite-plus'

export default defineConfig({
  test: {
    // Most suites start a D1 proxy. Bound concurrent proxies so local
    // validation does not exhaust ephemeral localhost ports.
    maxWorkers: 2
  }
})
