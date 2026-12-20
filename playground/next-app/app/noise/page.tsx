"use client"

import { useEffect, useState } from "react"

export default function Page() {
  const [ticks, setTicks] = useState(0)
  const [name, setName] = useState("")
  useEffect(() => {
    const timer = setInterval(() => setTicks((n) => n + 1), 400)
    return () => clearInterval(timer)
  }, [])
  return (
    <main style={{ maxWidth: 860, margin: "80px auto", minHeight: "200vh" }}>
      <h1>Page with its own activity</h1>
      <p id="ticker">Updated {ticks} times</p>
      <input aria-label="Name" value={name} onChange={(event) => setName(event.target.value)} />
      <p id="greeting">Hello {name || "stranger"}</p>
    </main>
  )
}
