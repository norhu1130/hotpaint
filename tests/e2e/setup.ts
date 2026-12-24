import { mkdirSync, rmSync } from "node:fs"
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

/** Pack the real package and install it the way a user would: npx, init, no prior install. */
export default function setup() {
  rmSync(WORK, { recursive: true, force: true })
  mkdirSync(WORK, { recursive: true })
  mustRun(REPO, "npm", ["pack", "--pack-destination", WORK])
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
}
