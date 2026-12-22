export default function Page() {
  return (
    <main style={{ maxWidth: 1200, margin: "20px auto" }}>
      {/* slot */}
      <div style={{ display: "flex", flexWrap: "wrap", gap: 4 }}>
        {Array.from({ length: 190 }, (_, i) => (
          <span key={i} style={{ width: 70, fontSize: 12 }}>
            Item {i}
          </span>
        ))}
      </div>
    </main>
  )
}
