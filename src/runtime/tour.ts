import { wait } from "../shared/wait"
/** Time to find the next place before something moves there. */
const PAUSE = 400
/** How often a live edit is looked for that has yet to reach the page. */
const POLL = 100

/** Plays one missed edit after another, until none is left or somebody stops it. */
export class Tour {
  private current: object | null = null

  constructor(
    private steps: {
      /** Play the next one. False when there is none. */
      next: () => Promise<boolean>
      /** Resolves when nothing is playing. */
      idle: () => Promise<void>
      /** An edit is being made right now, and goes first. */
      busy: () => boolean
      changed: () => void
    },
  ) {}

  get active(): boolean {
    return this.current !== null
  }

  async start() {
    if (this.current) return
    const tour = (this.current = {})
    this.steps.changed()
    const on = () => this.current === tour
    try {
      for (let first = true; on(); first = false) {
        await this.steps.idle()
        if (on() && !first) await wait(PAUSE)
        // A live edit can have begun to play in the pause.
        await this.steps.idle()
        while (on() && this.steps.busy()) {
          await wait(POLL)
          await this.steps.idle()
        }
        if (!on() || !(await this.steps.next())) break
      }
      if (on()) await this.steps.idle()
    } finally {
      if (on()) this.stop()
    }
  }

  stop() {
    if (!this.current) return
    this.current = null
    this.steps.changed()
  }
}
