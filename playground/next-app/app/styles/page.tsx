import styles from "./card.module.css"

export default function Page() {
  return (
    <main className="mx-auto mt-20 max-w-3xl">
      <h2 className={styles.title}>Styled by a module</h2>
      <div className="mt-10 flex justify-start">
        <button type="button" className="rounded-lg bg-neutral-900 px-5 py-3 text-white">
          Tailwind action
        </button>
      </div>
    </main>
  )
}
