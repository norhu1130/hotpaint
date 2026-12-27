import { spawnSync } from "node:child_process"
import { existsSync, mkdtempSync, realpathSync, rmSync, utimesSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { expect, onTestFinished, test } from "vitest"
import { discoveryPath, writeDiscovery } from "../../src/server/discovery"

test("a server that starts clears away the records of those that were killed", () => {
  const folder = (pid: number) => {
    const root = realpathSync.native(mkdtempSync(join(tmpdir(), "hotpaint-record-")))
    const path = discoveryPath(root)
    writeDiscovery(root, { v: 1, run: "r", token: "t", port: 1, pid })
    onTestFinished(() => {
      rmSync(root, { recursive: true, force: true })
      rmSync(path, { force: true })
    })
    return { root, path }
  }
  const dead = spawnSync(process.execPath, ["-e", ""]).pid
  const old = new Date(Date.now() - 2 * 24 * 60 * 60_000)

  const gone = folder(dead)
  rmSync(gone.root, { recursive: true })
  const forgotten = folder(dead)
  utimesSync(forgotten.path, old, old)
  const recent = folder(dead)
  const running = folder(process.pid)
  utimesSync(running.path, old, old)

  const next = folder(process.pid)
  expect([gone, forgotten, recent, running, next].map(({ path }) => existsSync(path))).toEqual([
    false,
    false,
    true,
    true,
    true,
  ])
})
