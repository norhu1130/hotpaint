"use client"

import { useEffect, useState } from "react"

const dot = (color: string) =>
  `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40"><circle cx="20" cy="20" r="18" fill="${color}"/></svg>`)}`

/** A page that keeps changing by itself, the way a feed with autoplay does. */
export default function Page() {
  const [tick, setTick] = useState(0)
  useEffect(() => {
    const timer = setInterval(() => setTick((n) => n + 1), 700)
    return () => clearInterval(timer)
  }, [])
  const odd = tick % 2 === 1
  return (
    <main style={{ maxWidth: 860, margin: "40px auto" }}>
      <h1>Restless</h1>
      <img id="cover" alt="" width={40} height={40} src={dot(odd ? "#dc2626" : "#2563eb")} />
      <p id="mood" style={{ color: odd ? "#dc2626" : "#171717", width: 200 }}>
        Mood
      </p>
      <p id="slider" style={{ marginLeft: odd ? 120 : 0, width: 200 }}>
        Slider
      </p>
      <ul id="feed">
        <li>First</li>
        {odd && <li>Extra</li>}
      </ul>
    </main>
  )
}
