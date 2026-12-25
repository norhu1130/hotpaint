import type { ReactNode } from "react"

type PanelProps = { id: string; left: number; align: "left" | "center"; children: ReactNode }

/** As wide as its words, with an amount at the right edge. */
function Panel({ id, left, align, children }: PanelProps) {
  return (
    <div
      id={id}
      style={{ position: "absolute", left, top: 20, padding: 12, background: "#e5e7eb" }}
    >
      <p style={{ margin: 0, textAlign: align, fontSize: 14 }}>{children}</p>
      <div style={{ display: "flex", justifyContent: "space-between" }}>
        <span>Total</span>
        <span>1,284</span>
      </div>
    </div>
  )
}

/** Words where no flat patch can hide them, and a panel that shrinks with its content. */
export default function Paint() {
  const gradient = "linear-gradient(90deg, #7c3aed, #f97316)"
  return (
    <main style={{ width: 720, margin: "40px auto", fontFamily: "Arial, sans-serif" }}>
      <section style={{ background: gradient, padding: 24, color: "#ffffff" }}>
        <h1 style={{ margin: 0, fontSize: 40 }}>Words on a gradient</h1>
        <p id="lines" style={{ margin: "12px 0 0", width: 260 }}>
          A few words that need more than one line on the same gradient
        </p>
      </section>
      <h2
        style={{
          margin: "24px 0",
          fontSize: 40,
          background: gradient,
          backgroundClip: "text",
          color: "transparent",
        }}
      >
        Letters made of color
      </h2>
      <div style={{ position: "relative" }}>
        <svg width="720" height="60" style={{ position: "absolute", inset: 0 }}>
          <circle cx="60" cy="30" r="28" fill="#fde68a" />
        </svg>
        <h3 style={{ position: "relative", margin: 0, lineHeight: "60px" }}>Over a drawing</h3>
      </div>
      <h4 style={{ margin: 0, opacity: 0.6 }}>Half there</h4>
      <div style={{ position: "relative", height: 120 }}>
        <Panel id="centered" left={0} align="center">
          A rather long line that makes the whole panel wide
        </Panel>
        <Panel id="leading" left={370} align="left">
          Another long line that makes this panel wide
        </Panel>
      </div>
    </main>
  )
}
