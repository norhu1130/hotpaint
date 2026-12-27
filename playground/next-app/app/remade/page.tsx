import { Bar } from "./Bar"
import { jobs, motto } from "./data"

export default function Page() {
  return (
    <>
      <Bar />
      <h1 style={{ width: 420, margin: 80, fontSize: 30, textWrap: "balance" }}>{motto}</h1>
      <ol style={{ margin: 80 }}>
        {jobs.map(({ title, role }) => (
          <li key={title} style={{ marginBottom: 24 }}>
            <h2>
              {title}
              <span aria-hidden="true">{" ↗"}</span>
            </h2>
            <p>{role}</p>
          </li>
        ))}
      </ol>
    </>
  )
}
