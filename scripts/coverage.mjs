// Lists every HTML element and CSS longhand that Chromium knows and checks each against the
// real snapshot and diff code. Writes docs/COVERAGE.md. Run: node scripts/coverage.mjs
import { build } from "esbuild"
import { chromium } from "@playwright/test"
import { writeFile } from "node:fs/promises"
import { fileURLToPath } from "node:url"

const root = fileURLToPath(new URL("..", import.meta.url))

// Element names from the HTML Living Standard index, plus obsolete ones Chromium still implements.
const ELEMENTS =
  `a abbr address area article aside audio b base bdi bdo blockquote body br button canvas caption
  cite code col colgroup data datalist dd del details dfn dialog div dl dt em embed fieldset
  figcaption figure footer form h1 h2 h3 h4 h5 h6 head header hgroup hr html i iframe img input ins
  kbd label legend li link main map mark menu meta meter nav noscript object ol optgroup option
  output p picture pre progress q rp rt ruby s samp script search section select slot small source
  span strong style sub summary sup table tbody td template textarea tfoot th thead time title tr
  track u ul var video wbr center dir font frame frameset marquee selectedcontent`.split(/\s+/)

const VALUES = `1px 7px 24px 60px -12px 50% 3em 200px 0 1 2 3 0.4 10 700 900 25% 75% 125%
  red transparent currentcolor none auto normal block inline inline-block flex grid contents
  hidden visible collapse scroll clip absolute relative fixed sticky static left right center
  justify start end flex-start flex-end space-between stretch baseline top bottom middle row
  column row-reverse column-reverse wrap nowrap bold italic oblique small-caps uppercase
  capitalize underline line-through overline dotted dashed solid double wavy serif monospace
  cursive rtl ltr vertical-rl sideways upright pre break-all anywhere balance ellipsis both
  border-box content-box padding-box text cover contain fill repeat-x no-repeat multiply
  difference isolate pointer crosshair all thin thick medium inset outset groove ridge square
  circle decimal inside outside table table-cell list-item always avoid dark light size layout
  paint strict inline-size horizontal vertical economy exact smooth optimizeSpeed pixelated
  crisp-edges geometricPrecision round butt bevel miter evenodd nonzero sub super text-top
  hanging ruby over under words from-font tabular-nums all-small-caps ordinal slashed-zero
  no-common-ligatures ultra-condensed x-large larger smaller min-content max-content fit-content
  paused running infinite forwards alternate ease-in 1s x`
  .split(/\s+/)
  .concat([
    "rgb(0, 128, 0)",
    "1 / 2",
    "span 2",
    "1fr 2fr",
    "repeat(2, 1fr)",
    "100px 50px",
    "10px 20px",
    "30px 10px",
    "4 2",
    "rotate(8deg)",
    "scale(1.3)",
    "translate(30px, 10px)",
    "blur(2px)",
    "grayscale(1)",
    "opacity(0.4)",
    "linear-gradient(red, blue)",
    "0 4px 12px rgba(0, 0, 0, 0.5)",
    "2px 2px red",
    "inset(10px)",
    "circle(40%)",
    '"x"',
    "a 1",
    "all 1s",
    '"wght" 700',
    '"liga" 0',
    "url(#a)",
    "8deg",
  ])

const PAGE = `<!doctype html><meta charset="utf-8"><style>body{margin:0;font:16px/1.4 sans-serif}</style>
<main id="fx" style="padding:20px;width:600px">
  <section id="box" style="display:flex;gap:8px;padding:12px;background:#eee">
    <div id="item" style="padding:8px;background:#fff;border:2px solid #333">Target text <span>inner</span></div>
    <p>Sibling one</p><p>Sibling two</p>
  </section>
  <p>After the box</p>
</main>`

// Planned cue for every element and property. See docs/ANIMATION_PLAN.md. First match wins.
const ROLES = {
  text: `h1 h2 h3 h4 h5 h6 p a button span li label td th strong em small code blockquote figcaption
    dt dd b i u s mark q cite abbr dfn kbd samp var sub sup time data ins del pre summary legend
    caption address bdi bdo rt font`,
  box: `div section article main nav header footer aside form ul ol dl menu figure fieldset details
    dialog hgroup search table thead tbody tfoot tr center dir hr ruby`,
  page: `html body`,
  media: `img picture video audio canvas iframe embed object`,
  control: `input textarea select option optgroup datalist output meter progress`,
  none: `head title meta link base style script noscript template slot source track col colgroup
    area map br wbr rp frame frameset marquee selectedcontent`,
}
const roleOf = (name) =>
  Object.keys(ROLES).find((role) => ROLES[role].split(/\s+/).includes(name)) ?? null

/** The first pattern that a property fits says how it is shown. @type {[string, RegExp][]} */
const FAMILIES = [
  [
    "standback",
    /^(animation|transition|view-transition|view-timeline|scroll-timeline|timeline-|trigger-|interpolate-size)/,
  ],
  [
    "silent",
    /^(cursor|pointer-events|user-select|touch-action|will-change|app-region|window-drag|interactivity|speak|resize|caret-|accent-color|field-sizing|appearance|forced-color-adjust|print-color-adjust|orphans|widows|break-|scroll-|overscroll-|scrollbar-|overflow-anchor|container-|contain|anchor-|reading-|math-|dynamic-range-limit|text-size-adjust|interest-delay|frame-sizing|buffered-rendering|color-interpolation|color-rendering|image-orientation|-webkit-user-modify|-webkit-user-drag|-webkit-tap-highlight-color|-webkit-locale|-webkit-rtl-ordering)/,
  ],
  [
    "svg",
    /^(fill|stroke|stop|flood|marker|lighting-color|vector-effect|alignment-baseline|baseline-shift|dominant-baseline|text-anchor|clip-rule|mask-type|shape-rendering)(-|$)|^(cx|cy|r|rx|ry|x|y|d)$/,
  ],
  ["appear", /^(visibility|content-visibility|overlay|backface-visibility)$/],
  ["transform", /^(transform|rotate|scale|translate|perspective|offset-|zoom)/],
  [
    "spacing",
    /^(margin-(?!trim)|padding-|gap|row-gap|column-gap|-webkit-border-(horizontal|vertical)-spacing)/,
  ],
  [
    "morph",
    /^(color|color-scheme|background-color|opacity|box-shadow|border-(?!image).*-(color|width|radius)|outline-(color|width|offset)|(column|row)-rule-(color|width))$/,
  ],
  [
    "drag",
    /^(top|left|right|bottom|inset-|position|float|clear|order|align-self|justify-self|vertical-align)/,
  ],
  [
    "resize",
    /^(width|height|(min|max)-|block-size|inline-size|aspect-ratio|flex-(basis|grow|shrink)|box-sizing)/,
  ],
  [
    "reflow",
    /^(display|flex-|grid-|justify-|align-|column-(count|width|fill|span|height|wrap)|table-layout|border-collapse|caption-side|empty-cells|writing-mode|-webkit-writing-mode|direction|unicode-bidi|margin-trim|-webkit-box-(align|flex|ordinal-group|orient|pack|direction)|list-style-position)/,
  ],
  [
    "restyle",
    /^(font-|baseline-source|letter-spacing|word-spacing|line-height|text-|white-space|word-break|overflow-wrap|line-break|-webkit-line-break|hyphen|tab-size|quotes|-webkit-text-|-webkit-font-smoothing|-webkit-line-clamp|ruby-|-webkit-ruby-position|initial-letter)/,
  ],
  [
    "sweep",
    /^(background-|border-|corner-|outline-style|(column|row)-rule-|rule-|clip|mask|-webkit-mask|filter|backdrop-filter|mix-blend-mode|isolation|z-index|overflow|object-|list-style-|counter-|content|shape-|image-rendering|-webkit-box-reflect|-webkit-border-image|box-decoration-break|-webkit-box-decoration-break|paint-order)/,
  ],
]
/** @type {(name: string) => string | null} */
const familyOf = (name) => FAMILIES.find(([, pattern]) => pattern.test(name))?.[0] ?? null
const FAMILY_NAMES = {
  drag: "Drag",
  resize: "Resize",
  spacing: "Spacing",
  reflow: "Reflow",
  transform: "Transform",
  restyle: "Restyle",
  morph: "Morph",
  sweep: "Sweep",
  appear: "Appear and leave",
  svg: "Sweep on the `svg` root",
  standback: "Stand back",
  silent: "Silent",
}
const ROLE_NAMES = {
  text: "Text: every recipe, including Type",
  box: "Box: every recipe except Type and Restyle",
  page: "Page: inset frame only",
  media: "Media: outline recipes only, content is never copied",
  control: "Control: silent by contract",
  none: "Not rendered or self-moving: silent",
}

const bundle = await build({
  stdin: {
    contents: `export { Registry, SEMANTIC, MEDIA, TEXTUAL, BOX, EXCLUDED } from "./src/runtime/snapshot"
export { diffFrames } from "./src/runtime/diff"
export { STYLE_NAMES } from "./src/runtime/types"`,
    resolveDir: root,
  },
  bundle: true,
  format: "iife",
  globalName: "HP",
  write: false,
  logLevel: "warning",
})

const browser = await chromium.launch()
const page = await browser.newPage({ viewport: { width: 800, height: 600 } })
await page.setContent(PAGE)
await page.addScriptTag({ content: bundle.outputFiles[0].text })

const elements = await page.evaluate((names) => {
  const { SEMANTIC, MEDIA, TEXTUAL, BOX, EXCLUDED } = window.HP
  return names.flatMap((name) => {
    const element = document.createElement(name)
    if (element instanceof HTMLUnknownElement) return []
    const is = (/** @type {string} */ selector) => element.matches(selector)
    const group = is(EXCLUDED)
      ? "excluded"
      : name === "body"
        ? "page"
        : is(MEDIA)
          ? "media"
          : is(SEMANTIC)
            ? "always"
            : is(TEXTUAL)
              ? "text"
              : is(BOX)
                ? "box"
                : "never"
    return [{ name, group }]
  })
}, ELEMENTS)

const css = await page.evaluate((values) => {
  const { Registry, diffFrames } = window.HP
  const registry = new Registry(() => {})
  registry.refresh()
  const base = registry.capture(0)
  const rank = { style: 4, move: 3, resize: 3, gone: 2 }
  const names = Array.from(getComputedStyle(document.body)).filter((name) => !name.startsWith("--"))
  return names.map((name) => {
    let best = null
    const unseen = []
    let changed = false
    for (const id of ["item", "box"]) {
      const element = document.getElementById(id)
      // Removing one longhand would also drop the fixture's own value for it.
      const inline = element.style.cssText
      const initial = getComputedStyle(element).getPropertyValue(name)
      let kept = 0
      for (const value of values) {
        if (!CSS.supports(name, value)) continue
        element.style.setProperty(name, value)
        if (getComputedStyle(element).getPropertyValue(name) !== initial) {
          changed = true
          const frame = registry.capture(1)
          const kinds = new Set(
            diffFrames(base, frame).flatMap((change) =>
              change.actions.map((action) => action.kind),
            ),
          )
          const kind = kinds.has("style")
            ? "style"
            : kinds.has("move") || kinds.has("reflow")
              ? "move"
              : kinds.has("resize")
                ? "resize"
                : kinds.has("leave") || kinds.has("appear")
                  ? "gone"
                  : null
          if (kind && (!best || rank[kind] > rank[best.kind])) best = { kind, id, value }
          if (!kind && kept++ < 4) unseen.push({ id, value })
        }
        element.style.cssText = inline
      }
    }
    return { name, best, unseen, changed, visible: null }
  })
}, VALUES)

// A value that Hotpaint did not notice: does it change any pixel?
const clip = { x: 0, y: 0, width: 800, height: 300 }
const shot = async () => (await page.screenshot({ clip })).toString("base64")
const plain = await shot()
const inline = await page.evaluate(() => ({
  item: document.getElementById("item").style.cssText,
  box: document.getElementById("box").style.cssText,
}))
for (const entry of css) {
  if ((entry.best && entry.best.kind !== "gone") || !entry.changed) continue
  for (const { id, value } of entry.unseen) {
    await page.evaluate(
      ([i, n, v]) => document.getElementById(i).style.setProperty(n, v),
      [id, entry.name, value],
    )
    const differs = (await shot()) !== plain
    await page.evaluate(
      ([i, text]) => (document.getElementById(i).style.cssText = text),
      [id, inline[id]],
    )
    if (differs) {
      entry.visible = { id, value }
      break
    }
  }
}
const version = browser.version()
await browser.close()

const groupOf = (entry) =>
  entry.best?.kind === "style"
    ? "style"
    : entry.best?.kind === "move" || entry.best?.kind === "resize"
      ? "geometry"
      : entry.visible
        ? "missed"
        : entry.best?.kind === "gone"
          ? "gone"
          : entry.changed
            ? "invisible"
            : "untested"
const by = (group) => css.filter((entry) => groupOf(entry) === group)
const code = (items) => items.map((item) => `\`${item}\``).join(", ") || "none"
const names = (group) => code(by(group).map((entry) => entry.name))
const tags = (group) =>
  code(elements.filter((element) => element.group === group).map((element) => element.name))
const count = (group) => elements.filter((element) => element.group === group).length
const where = { item: "the text box", box: "its flex container" }

const unplanned = [
  ...elements.filter((element) => !roleOf(element.name)).map((element) => element.name),
  ...css.filter((entry) => !familyOf(entry.name)).map((entry) => entry.name),
]
if (unplanned.length > 0) throw new Error(`No planned cue for: ${unplanned.join(", ")}`)
const planned = (family) => css.filter((entry) => familyOf(entry.name) === family)
const missedIn = (family) => planned(family).filter((entry) => groupOf(entry) === "missed").length

const lines = [
  "# Coverage",
  "",
  "Generated by `node scripts/coverage.mjs`. Do not edit by hand.",
  "",
  `Every HTML element and CSS longhand property that Chromium ${version} implements, checked against the snapshot and diff code in \`src/runtime\`. The observer's timing, noise and ownership rules are not part of this check.`,
  "",
  "## HTML elements",
  "",
  `${elements.length} elements. SVG and MathML content is not listed. The \`svg\` root is tracked as a box and everything inside it is excluded. MathML elements are never candidates. Most of those that are tracked while they hold text, such as \`div\`, \`li\`, \`td\`, \`span\` and \`i\`, are also tracked without it when they paint a background, border or shadow.`,
  "",
  "| Group | Count | Elements |",
  "| --- | --- | --- |",
  `| Always tracked | ${count("always")} | ${tags("always")} |`,
  `| Tracked as a box, content never copied | ${count("media")} | ${tags("media")} |`,
  `| Tracked while they hold text of their own | ${count("text")} | ${tags("text")} |`,
  `| Tracked while they paint a background, border or shadow | ${count("box")} | ${tags("box")} |`,
  `| The page: only its styles are compared | ${count("page")} | ${tags("page")} |`,
  `| Excluded, together with everything inside them | ${count("excluded")} | ${tags("excluded")} |`,
  `| Never tracked | ${count("never")} | ${tags("never")} |`,
  "",
  "Attribute-based exclusions apply to any element: `contenteditable`, `aria-live`, and the roles status, alert, log, timer, marquee, progressbar and textbox. `[role=button]` is always tracked.",
  "",
  "## CSS properties",
  "",
  `${css.length} longhand properties. Each was set to every supported value from a fixed list of ${VALUES.length}, once on a box with text and once on its flex container. A property counts as noticed when at least one value produced a change in \`diffFrames\`. For the rest, a screenshot decided whether a value changed any pixel.`,
  "",
  "A different page can give a different result for a single property. Geometry is noticed only when a tracked element moves or grows by 4 px or more.",
  "",
  "| Group | Count |",
  "| --- | --- |",
  `| Compared directly | ${by("style").length} |`,
  `| Noticed through position or size | ${by("geometry").length} |`,
  `| Visible on screen, not noticed | ${by("missed").length} |`,
  `| Noticed as an element that appears or leaves | ${by("gone").length} |`,
  `| No pixel changed in this fixture | ${by("invisible").length} |`,
  `| No listed value changed the computed value | ${by("untested").length} |`,
  "",
  "### Compared directly",
  "",
  names("style"),
  "",
  "### Noticed through position or size",
  "",
  names("geometry"),
  "",
  "### Visible on screen, not noticed",
  "",
  "| Property | Example value | Set on |",
  "| --- | --- | --- |",
  ...by("missed").map(
    ({ name, visible }) => `| \`${name}\` | \`${visible.value}\` | ${where[visible.id]} |`,
  ),
  "",
  "### Noticed as an element that appears or leaves",
  "",
  names("gone"),
  "",
  "### No pixel changed in this fixture",
  "",
  "Behavior, print, SVG, table, list, scrolling and animation settings, and properties that need content this fixture lacks.",
  "",
  names("invisible"),
  "",
  "### No listed value changed the computed value",
  "",
  names("untested"),
  "",
  "## Recipes",
  "",
  "Which cue each element and property is meant to get, from [the animation plan](ANIMATION_PLAN.md). The script fails when an element or property has no entry here. The measured groups above say what is noticed today.",
  "",
  "### Elements by role",
  "",
  "| Role | Count | Elements |",
  "| --- | --- | --- |",
  ...Object.keys(ROLES).map((role) => {
    const members = elements.filter((element) => roleOf(element.name) === role)
    return `| ${ROLE_NAMES[role]} | ${members.length} | ${code(members.map((element) => element.name))} |`
  }),
  "",
  "### Properties by recipe",
  "",
  "| Recipe | Count | Visible but not noticed | Properties |",
  "| --- | --- | --- | --- |",
  ...Object.keys(FAMILY_NAMES).map(
    (family) =>
      `| ${FAMILY_NAMES[family]} | ${planned(family).length} | ${missedIn(family)} | ${code(planned(family).map((entry) => entry.name))} |`,
  ),
  "",
]
await writeFile(`${root}/docs/COVERAGE.md`, lines.join("\n"))
console.log(
  `elements ${elements.length}: ` +
    ["always", "media", "text", "box", "page", "excluded", "never"]
      .map((group) => `${group} ${count(group)}`)
      .join(", "),
)
console.log(
  "planned: " +
    Object.keys(FAMILY_NAMES)
      .map((family) => `${family} ${planned(family).length} (missed ${missedIn(family)})`)
      .join(", "),
)
console.log(
  `css ${css.length}: ` +
    ["style", "geometry", "missed", "gone", "invisible", "untested"]
      .map((group) => `${group} ${by(group).length}`)
      .join(", "),
)
