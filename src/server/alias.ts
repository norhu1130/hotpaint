import { createHmac } from "node:crypto"

/** A name that says nothing about what it stands for, and that only this run can repeat. */
export const aliasOf = (token: string, value: string) =>
  createHmac("sha256", token).update(value).digest("base64url").slice(0, 16)

/** The same on both sides: the hook names a file this way and the bridge its own changes. */
export const fileAlias = (token: string, file: string) => aliasOf(token, `file:${file}`)
