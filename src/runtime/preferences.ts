import { PACES, type Pace, type Settings } from "../overlay/settings"

const MOTION = "hotpaint:motion"
const PACE = "hotpaint:speed"
const COMINGS = "hotpaint:added-removed"

/** Storage can be blocked. A choice then lasts for this page only. */
function read(key: string): string | null {
  try {
    return localStorage.getItem(key)
  } catch {
    return null
  }
}

function write(key: string, value: string) {
  try {
    localStorage.setItem(key, value)
  } catch {
    // See above.
  }
}

export function readMotion(): "on" | "off" | null {
  const value = read(MOTION)
  return value === "on" || value === "off" ? value : null
}

export const writeMotion = (on: boolean) => write(MOTION, on ? "on" : "off")

export function readSettings(): Settings {
  const pace = read(PACE) ?? ""
  return {
    pace: Object.hasOwn(PACES, pace) ? (pace as Pace) : "normal",
    comings: read(COMINGS) !== "off",
  }
}

export function writeSettings({ pace, comings }: Settings) {
  write(PACE, pace)
  write(COMINGS, comings ? "on" : "off")
}
