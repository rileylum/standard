import { defineConfig } from "vite"

/** The UI is served from src/shell; /rpc goes to the server (apps/server, on PORT 3000 by default). */
export default defineConfig({
  root: "src/shell",
  build: { outDir: "../../dist", emptyOutDir: true },
  server: { proxy: { "/rpc": "http://localhost:3000" } }
})
