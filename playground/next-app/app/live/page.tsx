export default function Page() {
  return (
    <main style={{ maxWidth: 860, margin: "40px auto" }}>
      <div style={{ display: "flex", justifyContent: "flex-start" }}>
        <div id="card" style={{ background: "#eeeeee", padding: 12, width: 200 }}>
          <strong>Card title</strong>
          <span> and a note</span>
        </div>
      </div>
      <div id="sized" style={{ background: "#dbeafe", width: 200, height: 40, marginTop: 16 }}>
        <span>Sized box</span>
      </div>
      <ul id="gapped" style={{ display: "flex", gap: 8, listStyle: "none", padding: 0 }}>
        <li>Ab</li>
        <li>Cd</li>
        <li>Ef</li>
      </ul>
      <p key="long" id="long" style={{ width: 260 }}>
        A paragraph that is long enough to take two lines in a narrow column.
      </p>
      {/* slot */}
      <p key="gone" id="gone">
        A line that will go
      </p>
      <p key="below" id="below">
        A line below everything
      </p>
      <p key="mixed" id="mixed" style={{ width: 260 }}>
        Plain start <b>bold part</b> plain end.
      </p>
      <div key="panel" id="panel" style={{ background: "#f5f5f4", padding: 12 }}>
        <p key="first">First in the panel</p>
        {/* panel slot */}
        <p key="last">Last in the panel</p>
      </div>
      <p key="after" id="after">
        After the panel
      </p>
    </main>
  )
}
