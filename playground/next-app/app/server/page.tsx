import Link from "next/link"

export default function Page() {
  return (
    <main style={{ maxWidth: 860, margin: "80px auto" }}>
      <h1 style={{ fontSize: 32 }}>Rendered on the server</h1>
      <p>This page has no client component.</p>
      <Link href="/">Back home</Link>
    </main>
  )
}
