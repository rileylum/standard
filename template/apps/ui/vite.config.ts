import { defineConfig, loadEnv } from "vite"

/** A host as a URL names it: an IPv6 address in brackets (::1 → [::1]). */
const urlHost = (host: string): string => host.includes(":") && !host.startsWith("[") ? `[${host}]` : host

/**
 * The UI is served from src/shell. /rpc goes to the server (apps/server), at the HOST and PORT it reads: 127.0.0.1
 * and 3000 unless they are set, as the server binds. A tool config imports no project module (the tool-config zone), so it reads them
 * itself, through Vite's loadEnv (the environment, then any .env file here).
 * cors: false, because Vite's default CORS answers any localhost origin's preflight, so another local page could
 * call the RPC through the proxy and read the reply.
 */
export default defineConfig(({ mode }) => {
  const { HOST = "127.0.0.1", PORT = "3000" } = loadEnv(mode, ".", ["HOST", "PORT"])
  return {
    root: "src/shell",
    build: { outDir: "../../dist", emptyOutDir: true },
    server: { cors: false, proxy: { "/rpc": `http://${urlHost(HOST)}:${PORT}` } }
  }
})
