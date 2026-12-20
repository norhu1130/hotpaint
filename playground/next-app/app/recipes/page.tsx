export default function Page() {
  return (
    <main style={{ maxWidth: 860, margin: "40px auto" }}>
      <p style={{ border: "2px solid #171717", padding: 8, borderRadius: 4, width: 240 }}>
        Bordered note
      </p>
      <p style={{ width: 240 }}>Plain words</p>
      <div id="card" style={{ backgroundColor: "#eeeeee", width: 240, height: 40 }} />
      <p style={{ padding: 8, background: "#eeeeee", width: 240 }}>Padded text</p>
      <p style={{ width: 120, background: "#eeeeee" }}>Turned</p>
      <ul style={{ display: "flex", justifyContent: "flex-start", listStyle: "none", padding: 0 }}>
        <li>One</li>
        <li>Two</li>
        <li>Three</li>
        <li>Four</li>
        <li>Five</li>
      </ul>
      <p>
        <mark>Marked words</mark>
      </p>
      <svg id="icon" width="40" height="40">
        <circle cx="20" cy="20" r="10" />
      </svg>
      {/* slot */}
    </main>
  )
}
