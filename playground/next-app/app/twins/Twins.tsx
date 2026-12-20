"use client"

const GENERATION = "a"

export default function Twins() {
  return (
    <main style={{ maxWidth: 860, margin: "80px auto" }}>
      <div style={{ display: "flex", gap: 16, justifyContent: "flex-start" }}>
        <button key={`${GENERATION}-1`} type="button">
          Choose plan
        </button>
        <button key={`${GENERATION}-2`} type="button">
          Choose plan
        </button>
      </div>
    </main>
  )
}
