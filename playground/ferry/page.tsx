/** The page in the README recording. `node scripts/record-readme.mjs` copies it into a test app. */
const ink = "#17302f"
const muted = "#5b706d"
const line = "1px solid rgba(23, 48, 47, 0.12)"

const departures = [
  { time: "08:40", island: "Inner Skerry", arrives: "09:25" },
  { time: "10:15", island: "Lambholm", arrives: "11:30" },
  { time: "11:00", island: "Farrow", arrives: "12:20" },
]

export default function Page() {
  return (
    <main
      style={{
        position: "relative",
        height: "100vh",
        overflow: "hidden",
        background: "#f2f5ef",
        color: ink,
        fontFamily: '"Avenir Next", Avenir, "Segoe UI", system-ui, sans-serif',
      }}
    >
      <Sea />
      <nav
        style={{
          position: "absolute",
          top: 28,
          left: 48,
          display: "flex",
          alignItems: "center",
          gap: 24,
          fontSize: 14,
          color: muted,
        }}
      >
        <strong style={{ fontSize: 18, fontWeight: 600, color: ink, marginRight: 12 }}>
          Skerry Line
        </strong>
        <span>Timetable</span>
        <span>Fares</span>
        <span>Islands</span>
      </nav>

      <section style={{ position: "absolute", top: 112, left: 48, width: 500 }}>
        <h1
          style={{
            fontSize: 44,
            lineHeight: "52px",
            fontWeight: 600,
            letterSpacing: "-0.02em",
            margin: 0,
          }}
        >
          Ferry tickets
        </h1>
        <p style={{ margin: "12px 0 0", fontSize: 17, lineHeight: "26px", color: muted }}>
          Three islands, one ticket, and room for your bike
        </p>

        <div
          style={{
            marginTop: 32,
            padding: 12,
            paddingLeft: 20,
            display: "flex",
            alignItems: "center",
            gap: 20,
            justifyContent: "flex-start",
            background: "#ffffff",
            border: line,
            borderRadius: 16,
          }}
        >
          <div style={{ fontSize: 15, lineHeight: "22px" }}>
            <div style={{ fontWeight: 600 }}>Saturday 12 June</div>
            <div style={{ color: muted, fontSize: 14 }}>2 adults, 1 bike</div>
          </div>
          <button
            type="button"
            style={{
              height: 48,
              padding: "0 24px",
              borderRadius: 10,
              fontSize: 16,
              fontWeight: 600,
              color: "#ffffff",
              backgroundColor: "#17302f",
            }}
          >
            Book a crossing
          </button>
        </div>

        <div style={{ marginTop: 32, display: "flex", gap: 2 }}>
          {departures.map((departure) => (
            <article
              key={departure.time}
              style={{
                width: 156,
                padding: 16,
                background: "#ffffff",
                border: line,
                borderRadius: 12,
              }}
            >
              <div style={{ fontSize: 22, lineHeight: "28px", fontWeight: 600 }}>
                {departure.time}
              </div>
              <div style={{ marginTop: 4, fontSize: 14 }}>{departure.island}</div>
              <div style={{ fontSize: 13, color: muted }}>arrives {departure.arrives}</div>
            </article>
          ))}
        </div>
      </section>
    </main>
  )
}

function Sea() {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 360 540"
      preserveAspectRatio="xMidYMid slice"
      style={{ position: "absolute", top: 0, right: 0, width: 360, height: "100%" }}
    >
      <rect width="360" height="540" fill="#cfe3dc" />
      <circle cx="248" cy="150" r="44" fill="#fbf3d9" />
      <path
        d="M0 268 L58 214 L96 232 L150 168 L204 226 L246 206 L318 262 L360 244 V320 H0Z"
        fill="#9dc2b8"
      />
      <path d="M120 300 L176 246 L214 262 L262 222 L312 266 L360 252 V330 H120Z" fill="#5f978c" />
      <path d="M0 300 H360 V540 H0Z" fill="#2f726c" />
      <path d="M0 372 Q90 360 180 372 T360 372 V540 H0Z" fill="#265f5b" />
      <path d="M0 452 Q90 438 180 452 T360 452 V540 H0Z" fill="#1d4c4a" />
      <path d="M292 292 v-22 h8 v22Z M290 270 h12 l-6 -9Z" fill="#fbf3d9" />
      <g>
        <path d="M84 366 H236 L220 396 H98Z" fill="#fbfaf4" />
        <path d="M91 380 H229 L220 396 H98Z" fill="#17302f" />
        <path d="M106 344 H208 L216 366 H106Z" fill="#fbfaf4" />
        <path d="M124 326 H184 L190 344 H124Z" fill="#fbfaf4" />
        <path d="M138 306 H156 V326 H138Z" fill="#e3b23c" />
        <path d="M138 306 H156 V312 H138Z" fill="#17302f" />
        <g fill="#5f978c">
          <rect x="116" y="351" width="12" height="7" rx="2" />
          <rect x="134" y="351" width="12" height="7" rx="2" />
          <rect x="152" y="351" width="12" height="7" rx="2" />
          <rect x="170" y="351" width="12" height="7" rx="2" />
          <rect x="188" y="351" width="12" height="7" rx="2" />
        </g>
      </g>
      <g stroke="#cfe3dc" strokeWidth="2" strokeLinecap="round" opacity="0.7">
        <path d="M40 398 H78 M52 406 H92 M232 404 H262" />
        <path d="M250 440 H286 M40 474 H84 M190 496 H238" opacity="0.5" />
      </g>
    </svg>
  )
}
