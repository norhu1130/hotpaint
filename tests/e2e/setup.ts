import { copyFileSync, mkdirSync, rmSync } from "node:fs"
import { setTimeout } from "node:timers/promises"
import {
  CLEAN,
  copyApp,
  mustRun,
  NEXT,
  PLAYGROUND,
  REPO,
  TARBALL,
  TEMPLATE,
  WORK,
} from "./consumer"

/**
 * Pack the real package and install it the way a user would: npx, init, no prior install.
 * The apps of a run take gigabytes, so they go when it ends. `KEEP=1` leaves them for a look.
 */
export default function setup() {
  rmSync(WORK, { recursive: true, force: true })
  mkdirSync(WORK, { recursive: true })
  // Runs at the same time share one, or each would build into the same folder.
  const { HOTPAINT_TARBALL } = process.env
  if (HOTPAINT_TARBALL) copyFileSync(HOTPAINT_TARBALL, TARBALL)
  else mustRun(REPO, "npm", ["pack", "--pack-destination", WORK])
  copyApp(PLAYGROUND, CLEAN)
  // Different npm versions write different lockfiles. That drift is not ours to measure.
  mustRun(CLEAN, "npm", ["install", ...(NEXT ? [`next@${NEXT}`] : [])])
  copyApp(CLEAN, TEMPLATE)
  const started = performance.now()
  mustRun(TEMPLATE, "npm", [
    "exec",
    "--yes",
    "--package",
    TARBALL,
    "--",
    "hotpaint",
    "init",
    "--from",
    TARBALL,
    "--agents",
    "all",
  ])
  console.log(`init in a clean consumer: ${Math.round(performance.now() - started)} ms`)
  return async () => {
    if (process.env.KEEP) return console.log(`The apps are kept in ${WORK}`)
    // Next.js can end before the process that writes its cache does.
    for (let attempt = 1; attempt <= 40; attempt++) {
      try {
        return rmSync(WORK, { recursive: true, force: true })
      } catch {
        await setTimeout(500)
      }
    }
    // What the tests found out stays true.
    console.warn(`Could not remove ${WORK}`)
  }
}
