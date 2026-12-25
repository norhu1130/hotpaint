/** The landing page of a company that does not exist, for `node scripts/record-readme.mjs saas`. */
import styles from "./page.module.css"

const TOTAL = 620

/** One request, from its first millisecond to its last. */
const spans = [
  { service: "gateway", name: "POST /checkout", from: 0, to: 612, depth: 0, color: "#6e7bf2" },
  { service: "auth", name: "verify session", from: 8, to: 46, depth: 1, color: "#3fb8a5" },
  { service: "cart", name: "load cart", from: 50, to: 104, depth: 1, color: "#57a6e8" },
  { service: "cart", name: "GET cart:8841", from: 58, to: 92, depth: 2, color: "#57a6e8" },
  { service: "orders", name: "SELECT orders", from: 108, to: 520, depth: 1, color: "#3c4048" },
  { service: "payments", name: "authorize card", from: 524, to: 588, depth: 1, color: "#d9a03f" },
  { service: "payments", name: "POST /v1/charges", from: 532, to: 580, depth: 2, color: "#d9a03f" },
  { service: "mail", name: "queue receipt", from: 590, to: 606, depth: 1, color: "#3fb8a5" },
]

const advice: { title: string; detail: string }[] = []

export default function Page() {
  return (
    <div className={styles.page}>
      <nav className={styles.nav}>
        <strong>
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path d="M2 5h13v3.6H2zM7 10.2h15v3.6H7zM4 15.4h9V19H4z" fill="#f4f5f6" />
          </svg>
          Plumbline
        </strong>
        <a className={styles.first}>Product</a>
        <a>Docs</a>
        <a>Customers</a>
        <a>Pricing</a>
        <a>Changelog</a>
        <a className={styles.login}>Log in</a>
      </nav>

      <h1 className={styles.headline}>
        <span>Find the slow query</span>
        <span>with distributed tracing</span>
      </h1>
      <div className={styles.actions}>
        <button className={styles.start} style={{ color: "#d5d7da", backgroundColor: "#1c1e21" }}>
          Start tracing
        </button>
        <p>Plumbline follows every request through your services and shows what held it up.</p>
      </div>

      <section className={styles.window}>
        <Sidebar />
        <div className={styles.content}>
          <header>
            <span>Traces</span>
            <i>/</i>
            <b>POST /checkout</b>
            <em>612 ms</em>
            <div className={styles.tabs}>
              <b>Waterfall</b>
              <span>Logs</span>
              <span>Errors</span>
            </div>
          </header>
          <Waterfall />
          <aside className={styles.inspector} style={{ right: 330 }}>
            <div className={styles.query}>
              <span>SELECT orders</span>
              <b>412 ms</b>
            </div>
            <code>
              <u>SELECT</u> * <u>FROM</u> orders
              <br />
              <u>WHERE</u> customer_id = <s>$1</s>
            </code>
            <dl>
              <dt>Rows read</dt>
              <dd>1,204,518</dd>
              <dt>Rows returned</dt>
              <dd>14</dd>
            </dl>
            {advice.map(({ title, detail }) => (
              <div key={title} className={styles.advice}>
                <b>{title}</b>
                <span>{detail}</span>
              </div>
            ))}
          </aside>
        </div>
      </section>
    </div>
  )
}

function Waterfall() {
  return (
    <div className={styles.waterfall}>
      <div className={styles.axis}>
        {[0, 200, 400, 600].map((ms) => (
          <span key={ms} style={{ left: `${(ms / TOTAL) * 100}%` }}>
            {ms} ms
          </span>
        ))}
      </div>
      {spans.map(({ service, name, from, to, depth, color }) => (
        <div key={name} className={styles.span}>
          <div style={{ paddingLeft: depth * 14 }}>
            <span>{name}</span>
          </div>
          <div className={styles.track}>
            <i
              title={service}
              style={{
                left: `${(from / TOTAL) * 100}%`,
                width: `${((to - from) / TOTAL) * 100}%`,
                backgroundColor: color,
              }}
            />
          </div>
        </div>
      ))}
    </div>
  )
}

/** Outlines on a grid of 16. */
const icons = {
  Inbox: "M2 9l2-6h8l2 6v4H2zM2 9h3.5l1 2h3l1-2H14",
  Traces: "M2 4h7M5 8h9M3 12h6",
  Metrics: "M2 13l4-5 3 2.5 5-7",
  Logs: "M3 3h10M3 6.5h10M3 10h7M3 13.5h5",
  Alerts: "M8 2a4 4 0 0 1 4 4v3l1.5 2.5h-11L4 9V6a4 4 0 0 1 4-4zM6.5 13.5h3",
}

function Sidebar() {
  return (
    <aside className={styles.sidebar}>
      <strong>
        <i>N</i>Northgate
      </strong>
      {Object.entries(icons).map(([name, path]) => (
        <a key={name} className={name === "Traces" ? styles.current : undefined}>
          <svg viewBox="0 0 16 16" aria-hidden="true">
            <path d={path} fill="none" stroke="currentColor" strokeWidth="1.3" />
          </svg>
          {name}
        </a>
      ))}
      <small>Services</small>
      {["gateway", "orders", "payments", "mail"].map((name) => (
        <a key={name}>
          <i
            className={styles.dot}
            style={{ background: spans.find(({ service }) => service === name)!.color }}
          />
          {name}
        </a>
      ))}
    </aside>
  )
}
