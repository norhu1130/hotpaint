export default function Page() {
  return (
    <main style={{ maxWidth: 860, margin: "80px auto" }}>
      <h1>Today</h1>
      <ul style={{ display: "grid", justifyItems: "start" }}>
        <li>
          <h2>Bread</h2>
          <p>Bread at 10 pm</p>
        </li>
        <li>
          <h2>Rye</h2>
          <p>Rye at 10 pm</p>
        </li>
        <li>
          <h2>Rolls</h2>
          <p>Rolls at 10 pm</p>
        </li>
        <li>
          <h2>Buns</h2>
          <p>Buns at 10 pm</p>
        </li>
      </ul>
    </main>
  )
}
