/** How long everything in a cue takes, compared with the usual. */
export const PACES = { slow: 2, normal: 1, fast: 0.6 } as const
export type Pace = keyof typeof PACES

export type Settings = {
  pace: Pace
  /** Animate elements that an edit adds or removes. Otherwise they come and go at once. */
  comings: boolean
}

const PACE_NAMES: Record<Pace, string> = { slow: "Slow", normal: "Normal", fast: "Fast" }
const SVG = "http://www.w3.org/2000/svg"

/** Two sliders, drawn here because a page can forbid pictures from elsewhere. */
function icon(): SVGElement {
  const svg = document.createElementNS(SVG, "svg")
  svg.setAttribute("viewBox", "0 0 16 16")
  svg.setAttribute("aria-hidden", "true")
  const path = document.createElementNS(SVG, "path")
  path.setAttribute(
    "d",
    "M1 5h7M12 5h3M8 5a2 2 0 1 0 4 0a2 2 0 1 0-4 0M1 11h3M8 11h7M4 11a2 2 0 1 0 4 0a2 2 0 1 0-4 0",
  )
  svg.append(path)
  return svg
}

function choice(
  type: "radio" | "checkbox",
  text: string,
  checked: boolean,
  change: (checked: boolean) => void,
) {
  const label = document.createElement("label")
  const input = document.createElement("input")
  input.type = type
  input.checked = checked
  if (type === "radio") input.name = "pace"
  input.addEventListener("change", () => change(input.checked))
  label.append(input, text)
  return label
}

/** The button next to the status, and what it opens. */
export class SettingsPanel {
  readonly button = document.createElement("button")
  readonly panel = document.createElement("div")

  constructor(settings: Settings, change: (settings: Settings) => void) {
    let now = settings
    const set = (part: Partial<Settings>) => change((now = { ...now, ...part }))
    this.button.type = "button"
    this.button.className = "gear"
    this.button.setAttribute("aria-label", "Hotpaint settings")
    this.button.append(icon())
    this.button.addEventListener("click", () => this.show(this.panel.hidden === true))

    const speed = document.createElement("fieldset")
    const legend = document.createElement("legend")
    legend.textContent = "Speed"
    speed.append(legend)
    for (const pace of Object.keys(PACES) as Pace[])
      speed.append(choice("radio", PACE_NAMES[pace], pace === now.pace, () => set({ pace })))
    const comings = choice(
      "checkbox",
      "Animate added and removed elements",
      now.comings,
      (checked) => set({ comings: checked }),
    )
    this.panel.className = "panel"
    this.panel.setAttribute("role", "group")
    this.panel.setAttribute("aria-label", "Hotpaint settings")
    this.panel.append(speed, comings)
    this.show(false)

    // The arrow keys that change the speed are not meant for the page.
    this.panel.addEventListener("keydown", (event) => {
      if (event.key !== "Escape") event.stopPropagation()
    })
    // Safari gives no focus to what is clicked, so the key can arrive anywhere.
    const leave = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || this.panel.hidden) return
      this.show(false)
      this.button.focus()
    }
    window.addEventListener("keydown", leave, { capture: true, passive: true })
  }

  show(open: boolean) {
    this.panel.hidden = !open
    this.button.setAttribute("aria-expanded", String(open))
  }
}
