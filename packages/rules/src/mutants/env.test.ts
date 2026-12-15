import { describe, expect, it } from "vitest"
import { forTests, outsideTheRepository } from "./index.ts"

/** The environment of what mutants starts (design P2; review v4-1 Fix 2 and 8). */

describe("the environment of every command", () => {
  it("leaves out git's repository variables, NODE_PATH and pnpm's workspace folder, in either spelling", () => {
    expect(outsideTheRepository).toMatchObject({
      GIT_DIR: undefined,
      GIT_WORK_TREE: undefined,
      NODE_PATH: undefined,
      NPM_CONFIG_WORKSPACE_DIR: undefined,
      npm_config_workspace_dir: undefined
    })
    expect(Object.keys(outsideTheRepository)).toEqual(expect.arrayContaining(["NPM_CONFIG_WORKSPACE_DIR", "npm_config_workspace_dir"]))
  })

  it("keeps the user's D-Bus session and runtime folder, which mutants' own systemd-run and systemctl need", () => {
    expect(Object.keys(outsideTheRepository)).not.toContain("DBUS_SESSION_BUS_ADDRESS")
    expect(Object.keys(outsideTheRepository)).not.toContain("XDG_RUNTIME_DIR")
  })
})

describe("the environment of what runs the tests", () => {
  it("leaves out the SSH agent, the password programs, the D-Bus session and the runtime folder, and keeps git local", () => {
    const [cmd, args] = forTests("/tmp/t", "node", ["vitest.mjs"])
    expect(cmd).toBe("env")
    const unset = args.flatMap((arg, at) => (args[at - 1] === "-u" ? [arg] : []))
    expect(unset).toEqual(["SSH_AUTH_SOCK", "GIT_ASKPASS", "SSH_ASKPASS", "DBUS_SESSION_BUS_ADDRESS", "XDG_RUNTIME_DIR"])
    expect(args.slice(-6)).toEqual([
      "GIT_TERMINAL_PROMPT=0",
      "GIT_CONFIG_NOSYSTEM=1",
      "GIT_CONFIG_GLOBAL=/dev/null",
      "TMPDIR=/tmp/t",
      "node",
      "vitest.mjs"
    ])
  })
})
