export const EASE = "cubic-bezier(.22,1,.36,1)"

/** Timing for one cue. Every wait rejects on abort so that cleanup runs at once. */
export class Clock {
  constructor(
    readonly signal: AbortSignal,
    readonly speed: number,
  ) {}

  ms(duration: number) {
    return duration * this.speed
  }

  wait(duration: number): Promise<void> {
    return new Promise((resolve, reject) => {
      if (this.signal.aborted) return reject(this.signal.reason)
      const abort = () => {
        clearTimeout(timer)
        reject(this.signal.reason)
      }
      const timer = setTimeout(() => {
        this.signal.removeEventListener("abort", abort)
        resolve()
      }, this.ms(duration))
      this.signal.addEventListener("abort", abort, { once: true })
    })
  }

  async animate(element: Element, frames: Keyframe[], duration: number, easing = EASE) {
    this.signal.throwIfAborted()
    const animation = element.animate(frames, {
      duration: this.ms(duration),
      easing,
      fill: "forwards",
    })
    const abort = () => animation.cancel()
    this.signal.addEventListener("abort", abort, { once: true })
    try {
      await animation.finished
    } catch {
      this.signal.throwIfAborted()
    } finally {
      this.signal.removeEventListener("abort", abort)
    }
  }
}
