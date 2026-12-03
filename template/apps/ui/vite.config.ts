import { defineConfig, loadEnv } from "vite"

/**
 * The UI is served from src/shell. /rpc goes to the server (apps/server), at the HOST and PORT it reads: 127.0.0.1
 * and 3000 unless they are set, as the server binds. A tool config imports no project module (the tool-config zone), so it reads them
 * itself, through Vite's loadEnv (the environment, then any .env file here).
 */
export default defineConfig(({ mode }) => {
  const { HOST = "127.0.0.1", PORT = "3000" } = loadEnv(mode, ".", ["HOST", "PORT"])
  return {
    root: "src/shell",
    build: { outDir: "../../dist", emptyOutDir: true },
    server: { proxy: { "/rpc": `http://${HOST}:${PORT}` } }
  }
})
