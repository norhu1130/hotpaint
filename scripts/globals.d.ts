import type { AddressInfo } from "node:net"

/** What the scripts put on the pages they measure, and what the overlay keeps there. */
declare global {
  interface Window {
    samples: { at: number; tag: boolean; y?: number; outlines: number }[]
    follow?: string
    /** Parts of the browser client, bundled for `coverage.mjs`. */
    // oxlint-disable-next-line typescript/no-explicit-any
    HP: any
  }
  interface Element {
    trail?: string[]
  }
}
declare module "node:http" {
  interface Server {
    /** The scripts listen on a port, never on a socket file. */
    address(): AddressInfo
  }
}
