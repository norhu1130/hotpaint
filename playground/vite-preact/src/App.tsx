import { useState } from "preact/hooks"

const dishes = ["Tomato soup", "Fresh bread"]

export function App() {
  const [count, setCount] = useState(0)
  return (
    <main>
      <h1>Lunch is ready</h1>
      <button onClick={() => setCount(count + 1)}>Order</button>
      <output>{count}</output>
      <div id="card" className="card">
        <strong>Today</strong>
      </div>
      <ul>
        {dishes.map((dish) => (
          <li key={dish}>{dish}</li>
        ))}
      </ul>
      {/* slot */}
      <p id="below">Open until three</p>
    </main>
  )
}
