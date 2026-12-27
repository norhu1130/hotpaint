import { copyFileSync, mkdirSync, rmSync } from "node:fs"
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
}
