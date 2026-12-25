import hotpaint from "../vite"

/** The part of Nuxt that is used here. */
type Nuxt = { options: { dev: boolean; vite: { plugins?: unknown[] } } }

/** A module of Nuxt that adds the plugin for Vite, and nothing at all to a build. */
export default function module(_options: unknown, nuxt: Nuxt) {
  if (!nuxt.options.dev) return
  nuxt.options.vite.plugins = [...(nuxt.options.vite.plugins ?? []), hotpaint()]
}
