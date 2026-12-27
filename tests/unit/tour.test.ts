import { expect, test, vi } from "vitest"
import { Tour } from "../../src/runtime/tour"

test("a live edit that begins between two missed ones is played to its end", async () => {
  vi.useFakeTimers()
  const order: string[] = []
  const missed = ["first", "second"]
  let playing: Promise<void> | null = null
  const play = (name: string) => {
    order.push(playing ? `${name} cuts in` : name)
    const own = new Promise<void>((done) => setTimeout(done, 1000)).then(() => {
      if (playing === own) playing = null
    })
    playing = own
  }
  const tour = new Tour({
    next: async () => {
      const name = missed.shift()
      if (name) play(name)
      return name !== undefined
    },
    idle: async () => {
      while (playing) await playing
    },
    busy: () => false,
    changed: () => {},
  })
  void tour.start()
  // The first ends after a second, and the next would begin 400 ms later.
  setTimeout(() => play("live"), 1200)
  await vi.advanceTimersByTimeAsync(6000)
  expect(order).toEqual(["first", "live", "second"])
  expect(tour.active).toBe(false)
  vi.useRealTimers()
})
