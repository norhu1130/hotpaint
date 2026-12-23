import { test as base, type BrowserContext } from "@playwright/test"

/** Hotpaint stays out of a browser that a program controls, unless it was turned on there. */
export const turnOn = (context: Pick<BrowserContext, "addInitScript">) =>
  context.addInitScript(() => {
    try {
      if (localStorage.getItem("hotpaint:motion") === null)
        localStorage.setItem("hotpaint:motion", "on")
    } catch {
      // The empty page before the first one has no storage.
    }
  })

export const test = base.extend({
  context: async ({ context }, use) => {
    await turnOn(context)
    await use(context)
  },
})
