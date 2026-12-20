"use client"

import { useState } from "react"

export default function Hero() {
  const [count, setCount] = useState(0)
  return (
    <section
      style={{
        maxWidth: 860,
        margin: "80px auto",
        padding: 24,
        background: "#fff",
        color: "#17171a",
      }}
    >
      <h1 style={{ fontSize: 40 }}>Build faster</h1>
      <p>Ship a small improvement today.</p>
      <div style={{ display: "flex", justifyContent: "flex-start" }}>
        <button
          type="button"
          onClick={() => setCount((n) => n + 1)}
          style={{
            backgroundColor: "#171717",
            color: "white",
            padding: "12px 20px",
            borderRadius: 10,
          }}
        >
          Get started
        </button>
      </div>
      <output aria-label="Clicks">{count}</output>
    </section>
  )
}
