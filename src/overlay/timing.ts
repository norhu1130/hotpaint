/** Quick to start and slow to arrive, as a hand moves a pointer. */
export const EASE = "cubic-bezier(.22,1,.36,1)"
/** For what moves on the page itself, which starts from rest. */
export const EASE_BOTH = "ease-in-out"

/** The beats of a cue in ms: the pointer gets there, the change happens, the marks go. */
export const REACH = 250
export const ACT = 400
export const FADE = 150
/** Slower, for text and for elements that travel, which the eye has to follow. */
export const SLOW_REACH = 300
export const SLOW_ACT = 500

/** One of several looks or texts that are played one after another. */
export const STEP = 700

/**
 * Waits that end within this many ms of each other, about a frame, end in the same task. On a
 * slow computer the cues of one edit begin some ms apart, because each of them measures first.
 */
const TOGETHER = 16
type Slot = { due: number; waiters: Set<() => void> }
const slots: Slot[] = []

/**
 * Like a timeout, except that waits which end at about the same time end together. The cues
 * of one edit each wait by themselves, and a frame between two timeouts would show one of
 * them a step ahead of the others.
 */
function later(run: () => void, delay: number): () => void {
  const due = performance.now() + delay
  let slot = slots.find((other) => Math.abs(other.due - due) <= TOGETHER)
  if (!slot) {
    const made: Slot = { due, waiters: new Set() }
    slot = made
    slots.push(made)
    setTimeout(() => {
      slots.splice(slots.indexOf(made), 1)
      for (const waiter of made.waiters) waiter()
    }, delay)
  }
  const { waiters } = slot
  waiters.add(run)
  return () => waiters.delete(run)
}

/**
 * Starts an animation now and not when the browser gets to it. Safari let the outline of a cue
 * begin some frames after the element that it goes with.
 */
export function startNow(animation: Animation) {
  const now = document.timeline.currentTime
  if (now !== null) animation.startTime = now
}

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
        cancel()
        reject(this.signal.reason)
      }
      const cancel = later(() => {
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
    startNow(animation)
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
