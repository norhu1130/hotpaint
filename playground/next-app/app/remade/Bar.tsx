"use client"

// @refresh reset
// Makes this file anew with every update, as Next.js 15 does here without being asked.

import { useEffect, useState } from "react"
import { site } from "./data"

/** Knows only after it was mounted what it has to show, as a button for the theme does. */
function Theme() {
  const [dark, setDark] = useState<boolean | null>(null)
  useEffect(() => setDark(document.documentElement.classList.contains("dark")), [])
  return (
    <button type="button" aria-label="Theme">
      {dark === null ? (
        <span style={{ display: "block", width: 16, height: 16 }} />
      ) : (
        <svg width="16" height="16" viewBox="0 0 24 24" aria-hidden="true">
          <circle cx="12" cy="12" r={dark ? 4 : 9} />
        </svg>
      )}
    </button>
  )
}

function Greeting() {
  const [name, setName] = useState("nobody")
  useEffect(() => setName("a visitor"), [])
  return <span id="greeting">Hello {name}</span>
}

export function Bar() {
  return (
    <header style={{ display: "flex", gap: 24, padding: 16 }}>
      <b>{site}</b>
      <Theme />
      <Greeting />
    </header>
  )
}
