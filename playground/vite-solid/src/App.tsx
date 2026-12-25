import { createSignal, For } from "solid-js"

const dishes = ["Tomato soup", "Fresh bread"]

export function App() {
  const [count, setCount] = createSignal(0)
  return (
    <main>
      <h1>Lunch is ready</h1>
      <button onClick={() => setCount(count() + 1)}>Order</button>
      <output>{count()}</output>
      <div id="card" class="card">
        <strong>Today</strong>
      </div>
      <ul>
        <For each={dishes}>{(dish) => <li>{dish}</li>}</For>
      </ul>
      <p id="below">Open until three</p>
    </main>
  )
}
