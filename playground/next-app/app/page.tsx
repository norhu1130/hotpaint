import Link from "next/link"
import Hero from "./Hero"

export default function Page() {
  return (
    <main>
      <Hero />
      <Link href="/server">Server page</Link> <Link href="/styles">Styles</Link>
    </main>
  )
}
