import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { createServer } from "node:http"
import type { AddressInfo } from "node:net"
import { dirname, join } from "node:path"
import { expect, type Page } from "@playwright/test"
import { App, breakable, type Sample } from "./app"
import { test } from "./base"
import { copyApp, mustRun, REPO, serve, TARBALL, WORK } from "./consumer"

/** The ways to style an app, each in an app of its own: a change is shown once and as it is. */

type Step = {
  file: string
  from: string
  to: string
  /** What the tags say, in any order. Empty for a move, which has no words. */
  says: RegExp[]
}
type Case = {
  app?: "react" | "vue" | "svelte"
  packages: string[]
  files: Record<string, string>
  steps: Step[]
}

const config = (view: string, line: string, call: string) =>
  `import { defineConfig } from "vite"\n${view}\n${line}\nexport default defineConfig({ plugins: [${call}] })\n`
const REACT = 'import react from "@vitejs/plugin-react"'
const page = (head: string, button: string, wrap = 'className="flex justify-start"') =>
  `${head}\nexport function App() {\n  return (\n    <main>\n      <div ${wrap}>${button}</div>\n` +
  "      <p>Some words here</p>\n    </main>\n  )\n}\n"

const LOOK = "bg-blue-600 px-4 py-2"
const MARKUP =
  `<main><div class="flex justify-start"><button class="${LOOK}">Buy now</button></div>` +
  "<p>Some words here</p></main>"

const FILL = /fill/
const PADDING = /padding 8px 16px → 24px 48px/
/** The same steps for whatever understands the class names of Tailwind. */
const utilities = (file: string): Step[] => [
  { file, from: "bg-blue-600", to: "bg-red-600", says: [FILL] },
  { file, from: "px-4 py-2", to: "px-12 py-6", says: [PADDING] },
  { file, from: "justify-start", to: "justify-end", says: [] },
  // Several at once, one of them with a value of its own. A tag names the most telling one.
  {
    file,
    from: "bg-red-600 px-12 py-6",
    to: "bg-[#0a7d55] px-4 py-2 rounded-full",
    says: [/padding 24px 48px → 8px 16px/],
  },
]
const declarations = (file: string): Step[] => [
  { file, from: "#2563eb", to: "#dc2626", says: [FILL] },
  { file, from: "8px 16px", to: "24px 48px", says: [PADDING] },
]
const BLOCK = "{ background: #2563eb; padding: 8px 16px; border: 0 }"

const CASES: Record<string, Case> = {
  "Tailwind 4": {
    packages: ["tailwindcss@4", "@tailwindcss/vite@4"],
    files: {
      "vite.config.ts": config(REACT, 'import tw from "@tailwindcss/vite"', "react(), tw()"),
      "src/tw.css": '@import "tailwindcss";\n@theme {\n  --color-brand: #2563eb;\n}\n',
      "src/App.tsx": page(
        'import "./tw.css"',
        `<button className="${LOOK}">Buy now</button><i className="bg-brand p-4">Brand</i>`,
      ),
    },
    steps: [
      ...utilities("src/App.tsx"),
      { file: "src/tw.css", from: "#2563eb", to: "#dc2626", says: [FILL] },
    ],
  },
  "Tailwind 3": {
    packages: ["tailwindcss@3", "postcss", "autoprefixer"],
    files: {
      "postcss.config.js": "export default { plugins: { tailwindcss: {}, autoprefixer: {} } }\n",
      "tailwind.config.js":
        'export default {\n  content: ["./index.html", "./src/**/*.tsx"],\n' +
        '  theme: { extend: { colors: { brand: "#2563eb" } } },\n}\n',
      "src/tw.css": "@tailwind base;\n@tailwind components;\n@tailwind utilities;\n",
      "src/App.tsx": page(
        'import "./tw.css"',
        `<button className="${LOOK}">Buy now</button><i className="bg-brand p-4">Brand</i>`,
      ),
    },
    steps: [...utilities("src/App.tsx")],
  },
  "Tailwind 4 with Vue": {
    app: "vue",
    packages: ["tailwindcss@4", "@tailwindcss/vite@4"],
    files: {
      "vite.config.ts": config(
        'import vue from "@vitejs/plugin-vue"',
        'import tw from "@tailwindcss/vite"',
        "vue(), tw()",
      ),
      "src/style.css": '@import "tailwindcss";\n',
      "src/App.vue": `<template>${MARKUP}</template>\n`,
    },
    steps: utilities("src/App.vue"),
  },
  "Tailwind 4 with Svelte": {
    app: "svelte",
    packages: ["tailwindcss@4", "@tailwindcss/vite@4"],
    files: {
      "vite.config.ts": config(
        'import { svelte } from "@sveltejs/vite-plugin-svelte"',
        'import tw from "@tailwindcss/vite"',
        "svelte(), tw()",
      ),
      "src/style.css": '@import "tailwindcss";\n',
      "src/App.svelte": `${MARKUP}\n`,
    },
    steps: utilities("src/App.svelte"),
  },
  UnoCSS: {
    packages: ["unocss"],
    files: {
      "vite.config.ts": config(REACT, 'import uno from "unocss/vite"', "uno(), react()"),
      "uno.config.ts":
        'import { defineConfig, presetWind3 } from "unocss"\nexport default defineConfig({ presets: [presetWind3()] })\n',
      "src/App.tsx": page(
        'import "virtual:uno.css"',
        `<button className="${LOOK}">Buy now</button>`,
      ),
    },
    steps: utilities("src/App.tsx"),
  },
  "CSS Modules": {
    packages: [],
    files: {
      "src/a.module.css": `.look ${BLOCK}\n`,
      "src/App.tsx": page(
        'import s from "./a.module.css"',
        "<button className={s.look}>Buy now</button>",
        "",
      ),
    },
    steps: declarations("src/a.module.css"),
  },
  "a component next to a value": {
    packages: [],
    files: {
      // React cannot keep the elements of a file that exports more than components.
      "src/button.tsx":
        'export const look = "look"\n' +
        `export const Button = (props: { children: string }) => <button style={{ background: "#2563eb", padding: "8px 16px", border: 0 }} {...props} />\n`,
      // Made anew as well: other ids in the drawing, words in a closed panel and for readers.
      "src/extras.tsx":
        'import { useId } from "react"\nimport { look } from "./button"\n' +
        `export const Extras = () => { const id = useId(); return <div className={look} key={id}>
  <svg width="40" height="40"><defs><linearGradient id={id}><stop stopColor="red" /></linearGradient></defs><rect width="40" height="40" fill={\`url(#\${id})\`} /></svg>
  <div style={{ width: 20, overflow: "hidden" }}><span style={{ marginLeft: 16, whiteSpace: "nowrap" }}>Advisors</span></div>
</div> }\n`,
      "src/App.tsx": page(
        'import { Button, look } from "./button"\nimport { Extras } from "./extras"',
        "<Button>Buy now</Button><Extras className={look} />",
        "",
      ),
    },
    steps: declarations("src/button.tsx"),
  },
  "a plain box that gets a background": {
    packages: [],
    files: { "src/App.tsx": page("", "<button>Buy now</button>", "style={{ padding: 8 }}") },
    steps: [
      {
        file: "src/App.tsx",
        from: "padding: 8 ",
        to: 'padding: 8, background: "#2563eb" ',
        says: [FILL],
      },
      { file: "src/App.tsx", from: ', background: "#2563eb"', to: "", says: [FILL] },
    ],
  },
  Sass: {
    packages: ["sass"],
    files: {
      "src/a.scss": "$c: #2563eb;\n.look { background: $c; padding: 8px 16px; border: 0 }\n",
      "src/App.tsx": page('import "./a.scss"', '<button className="look">Buy now</button>', ""),
    },
    steps: declarations("src/a.scss"),
  },
  "styled-components": {
    packages: ["styled-components@6"],
    files: {
      "src/App.tsx": page(
        `import styled from "styled-components"\nconst Look = styled.button\`${BLOCK.slice(2, -2)}\``,
        "<Look>Buy now</Look>",
        "",
      ),
    },
    steps: declarations("src/App.tsx"),
  },
  Emotion: {
    packages: ["@emotion/react", "@emotion/styled"],
    files: {
      "src/App.tsx": page(
        `import styled from "@emotion/styled"\nconst Look = styled.button\`${BLOCK.slice(2, -2)}\``,
        "<Look>Buy now</Look>",
        "",
      ),
    },
    steps: declarations("src/App.tsx"),
  },
}

/** What the tags said one after the other, each once. */
const tagsOf = (samples: Sample[]) =>
  samples.flatMap(({ tag }, i) => (tag && tag !== samples[i - 1]?.tag ? [tag] : []))

test.describe.configure({ mode: "parallel" })

for (const [name, { app: view = "react", packages, files, steps }] of Object.entries(CASES))
  test(`Y1 ${name}`, async ({ page }) => {
    test.setTimeout(180_000)
    const dir = join(WORK, `styles ${name}`)
    copyApp(join(REPO, `playground/vite-${view}`), dir)
    for (const [file, text] of Object.entries(files)) writeFileSync(join(dir, file), text)
    mustRun(dir, "npm", ["install", "--no-audit", "--no-fund", "-D", ...packages])
    const init = ["hotpaint", "init", "--from", TARBALL, "--agents", "claude"]
    mustRun(dir, "npm", ["exec", "--yes", "--package", TARBALL, "--", ...init])
    const server = await serve(dir, "npm", ["run", "dev", "--", "--port", "0"])
    try {
      const app = new App(dir, server, page)
      await app.open()
      for (const { file, from, to, says } of steps) {
        await page.evaluate(() => void (window.samples.length = 0))
        await app.edit(file, from, to)
        const tags = tagsOf(await app.playback())
        const told = `${from} → ${to}: ${JSON.stringify(tags)}`
        expect(
          tags.every((tag) => tag.startsWith("Claude")),
          told,
        ).toBe(true)
        for (const words of says)
          expect(
            tags.some((tag) => words.test(tag)),
            told,
          ).toBe(true)
        // The look between two stylesheets is nobody's edit.
        expect(tags.join(), told).not.toMatch(/1px 6px|2px 6px|→ 0px|added|removed/)
        await app.baseline()
      }
    } finally {
      await server.stop()
      rmSync(dir, { recursive: true, force: true })
    }
  })

/** An app of its own with these files, open in the page. `addressOf` can put a backend in front. */
async function running(
  name: string,
  files: Record<string, string>,
  page: Page,
  use: (app: App) => Promise<void>,
  addressOf: (
    url: string,
    dir: string,
    output: () => string,
  ) => Promise<{ url: string; close?: () => void }> = (url) => Promise.resolve({ url }),
  afterInit: (dir: string) => void = () => {},
) {
  test.setTimeout(120_000)
  const dir = join(WORK, `styles ${name} ${test.info().workerIndex}`, "app")
  mkdirSync(dirname(dir), { recursive: true })
  copyApp(join(REPO, "playground/vite-react"), dir)
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, file)), { recursive: true })
    writeFileSync(join(dir, file), text)
  }
  mustRun(dir, "npm", ["install", "--no-audit", "--no-fund"])
  mustRun(dir, "npm", ["install", "--no-audit", "--no-fund", "-D", TARBALL])
  const init = ["hotpaint", "init", "--from", TARBALL, "--agents", "claude"]
  mustRun(dir, "npm", ["exec", "--", ...init])
  afterInit(dir)
  const server = await serve(dir, "npm", ["run", "dev", "--", "--port", "0"])
  const { url, close } = await addressOf(server.url, dir, server.output)
  try {
    const app = new App(dir, { ...server, url }, page)
    await app.open()
    await use(app)
  } finally {
    close?.()
    await server.stop()
    rmSync(dirname(dir), { recursive: true, force: true })
  }
}

const tagsNow = async (page: Page) => tagsOf(await page.evaluate(() => window.samples))

/** What an app shows until its data is there, and then. */
const loadingApp = (before: string, after: string) => `import { useEffect, useState } from "react"
const LIMIT = 10
export function App() {
  const [ready, setReady] = useState(false)
  useEffect(() => {
    const timer = setTimeout(() => setReady(true), 2500)
    return () => clearTimeout(timer)
  }, [])
  const bar = { background: "#eee", height: 40 }
  return ready ? <main data-limit={LIMIT}>${after}</main> : <main data-limit={LIMIT}>${before}</main>
}
`
const LOADED = `<header style={bar} /><h1>Orders</h1><img alt="" width="80" height="80" /><button>Export</button>`
const LOADERS = {
  "only a loader": `<svg width="60" height="60"><circle r="20" cx="30" cy="30" /></svg>`,
  "a header and a skeleton": `<header style={bar} /><nav>Menu</nav><p>Help</p><div className="card-skeleton" style={bar} />`,
  "a header and words": `<header style={bar} /><nav>Menu</nav><p>Help</p><p>Loading…</p>`,
}
for (const [name, before] of Object.entries(LOADERS))
  test(`Y2 an edit while the page shows ${name}`, async ({ page }) => {
    const files = { "src/App.tsx": loadingApp(before, LOADED) }
    await running(`loading ${name}`, files, page, async (app) => {
      await expect(page.getByText("Export")).toHaveCount(0)
      await app.edit("src/App.tsx", "LIMIT = 10", "LIMIT = 20")
      await expect(page.getByText("Export")).toBeVisible()
      await page.waitForTimeout(2500)
      expect(await tagsNow(page)).toEqual([])
      // Once it stands, an edit is shown as always.
      await app.edit("src/App.tsx", "Orders", "Open orders")
      expect(tagsOf(await app.playback()).join()).toContain("Claude")
    })
  })

/** A server that needs six seconds for an edit. */
const SLOW = {
  "vite.config.ts": `import { defineConfig } from "vite"
import react from "@vitejs/plugin-react"
const slow = {
  name: "slow",
  configureServer(server) {
    server.middlewares.use((request, response, next) =>
      setTimeout(next, /App\\.tsx\\?t=/.test(request.url) ? 6000 : 0),
    )
  },
}
export default defineConfig({ plugins: [react(), slow] })
`,
}

test("Y3 an app that needs six seconds for an edit", async ({ page }) => {
  await running("slow", SLOW, page, async (app) => {
    await app.edit("src/App.tsx", "Open until three", "Open until four")
    await expect(page.getByText("Open until four")).toBeVisible({ timeout: 12_000 })
    await expect.poll(async () => (await tagsNow(page)).join()).toContain("Claude")
    expect((await app.trail()).join()).toContain("the page followed late")
    // It is not offered as missed as well.
    await expect(page.locator("hotpaint-overlay .missed")).toBeHidden()
  })
})

test("Y18 a style that comes after six seconds is not dropped without a word", async ({ page }) => {
  const app = readFileSync(join(REPO, "playground/vite-react/src/App.tsx"), "utf8")
  const plain = '<p id="below">'
  const files = {
    ...SLOW,
    "src/App.tsx": app.replace(plain, '<p id="below" style={{ background: "#dbeafe" }}>'),
  }
  await running("slow style", files, page, async (app) => {
    await app.edit("src/App.tsx", "#dbeafe", "#fecaca")
    const box = page.locator("#below")
    await expect(box).toHaveCSS("background-color", "rgb(254, 202, 202)", { timeout: 12_000 })
    const note = page.getByRole("button", { name: /not located/ })
    await expect(note).toHaveText("1 edit not located ×")
  })
})

test("Y19 the page follows an edit only after the connection is back", async ({ page }) => {
  await breakable({ page })
  await running("slow gap", SLOW, page, async (app) => {
    await page.evaluate(() => window.breakOff(true))
    await app.edit("src/App.tsx", "Open until three", "Open until four")
    await page.evaluate(() => window.breakOff(false))
    await expect(app.chip).toHaveText("Hotpaint · Connected")
    await expect(page.getByText("Open until four")).toBeVisible({ timeout: 12_000 })
    await expect.poll(async () => (await tagsNow(page)).join()).toContain("Claude")
    await expect(page.getByRole("button", { name: /not located/ })).toBeHidden()
  })
})

test("Y4 a template of a backend, next to the app", async ({ page }) => {
  const template = "../templates/home.html"
  const files: Record<string, string> = {
    [template]:
      '<!doctype html><html lang="en"><body><h1>{{ shop }} is open</h1><p>Fresh bread today</p><div id="root"></div></body></html>',
  }
  const backend = async (vite: string, dir: string, output: () => string) => {
    // The folder is named while Vite runs, which then starts itself again.
    const config = join(dir, "vite.config.ts")
    const text = readFileSync(config, "utf8")
    writeFileSync(config, text.replace("[]", '["../templates"]'))
    await expect.poll(output).toContain("server restarted")
    const server = createServer((_, response) => {
      const source = readFileSync(join(dir, template), "utf8").replace("{{ shop }}", "Bakery")
      const script = `<script type="module" src="${new URL(vite).origin}/@vite/client"></script>`
      response.writeHead(200, { "content-type": "text/html" })
      response.end(source.replace("</body>", `${script}</body>`))
    }).listen(0, "localhost")
    await new Promise((resolve) => server.once("listening", resolve))
    const { port } = server.address() as AddressInfo
    return { url: `http://localhost:${port}`, close: () => void server.close() }
  }
  await running(
    "backend",
    files,
    page,
    async (app) => {
      // The page is loaded again at once, as a plugin for that does.
      await app.edit(template, "Fresh bread today", "Warm bread today")
      await page.reload()
      await expect.poll(async () => (await tagsNow(page)).join()).toContain("Claude")
      await app.baseline()
      // Loaded again by hand, long after the edit.
      await app.edit(template, "Warm bread today", "Rye bread today")
      await page.waitForTimeout(4500)
      await page.reload()
      await expect(page.locator("hotpaint-overlay .missed")).toBeVisible()
    },
    backend,
    (dir) => {
      const config = join(dir, "vite.config.ts")
      const text = readFileSync(config, "utf8")
      expect(text).toContain("hotpaint()")
      writeFileSync(config, text.replace("hotpaint()", "hotpaint({ watch: [] })"))
      const hotpaint = (command: string) => mustRun(dir, "npm", ["exec", "--", "hotpaint", command])
      expect(hotpaint("doctor")).toContain("vite.config.ts loads Hotpaint")
    },
  )
})

const appWith = (body: string, head = "") => `${head}
export function App() {
  return (
    <>${body}</>
  )
}
`
const LINES = Array.from({ length: 40 }, (_, i) => `<p>Line ${i}</p>`).join("")
const offer = (page: Page) => page.getByRole("button", { name: /^Show \d+ missed/ })

test("Y5 the first section of an app that is almost empty", async ({ page }) => {
  const files = { "src/App.tsx": appWith("<main><h1>Hello</h1>{/* here */}</main>") }
  await running("first section", files, page, async (app) => {
    const section = `<section className="card"><button>Order now</button></section>`
    await app.edit("src/App.tsx", "{/* here */}", section)
    expect(tagsOf(await app.playback()).join()).toContain("Claude")
  })
})

test("Y6 a long section in a box that scrolls inside of the window", async ({ page }) => {
  const shell = `<div style={{ height: "100vh", overflow: "hidden", display: "flex" }}>
    <nav><a href="#a">Home</a><a href="#b">Orders</a><a href="#c">Settings</a></nav>
    <div style={{ overflowY: "auto", flex: 1 }}><h1>Orders</h1><p>All of today</p>{/* here */}</div>
  </div>`
  await running("shell", { "src/App.tsx": appWith(shell) }, page, async (app) => {
    await app.edit("src/App.tsx", "{/* here */}", `<section className="card">${LINES}</section>`)
    expect(tagsOf(await app.playback()).join()).toContain("Claude")
  })
})

test("Y7 after a reload, words that were there before the edit are not called new", async ({
  page,
}) => {
  const files = {
    "src/App.tsx": appWith("<h1>Orders</h1><p>Two of them</p><button>Save</button>"),
    "src/Settings.tsx": "export const Settings = () => <form>{/* here */}</form>\n",
  }
  files["src/App.tsx"] = files["src/App.tsx"].replace(
    "<h1>",
    '{location.hash === "#never" && <Settings />}<h1>',
  )
  files["src/App.tsx"] = `import { Settings } from "./Settings"\n${files["src/App.tsx"]}`
  await running("save", files, page, async (app) => {
    await app.edit("src/Settings.tsx", "{/* here */}", "<button>Save</button>")
    await page.waitForTimeout(4500)
    await page.reload()
    await expect(app.chip).toHaveText("Hotpaint · Connected")
    await page.waitForTimeout(2000)
    await expect(offer(page)).toBeHidden()
  })
})

test("Y8 a new style out of view is not called an addition", async ({ page }) => {
  const body = `<h1>Top</h1>${LINES}${LINES}<h2 className="title">Far below</h2>`
  await running("below", { "src/App.tsx": appWith(body) }, page, async (app) => {
    await app.edit("src/App.tsx", 'className="title"', 'className="title card"')
    await expect(offer(page)).toBeVisible({ timeout: 8000 })
    const from = (await app.samples()).length
    await offer(page).click()
    await expect
      .poll(async () => tagsOf((await app.samples()).slice(from)).join())
      .toContain("Claude")
    expect(tagsOf((await app.samples()).slice(from)).join()).not.toContain("added")
  })
})

test("Y9 a class that nobody uses yet does not bring the old look back", async ({ page }) => {
  const style = ".title { color: rgb(200, 0, 0); }\n.soup { padding: 12px; background: #eee; }\n"
  const body = `<h1 className="title">Lunch</h1><div className="soup">Soup</div><p>Bread</p>`
  const files = {
    "src/look.css": style,
    "src/App.tsx": appWith(body, 'import "./look.css"\n'),
  }
  await running("renamed", files, page, async (app) => {
    await page.evaluate(() => {
      const card = document.querySelector(".soup")!
      const seen: string[] = []
      const look = () => {
        const { padding } = getComputedStyle(card)
        if (seen.at(-1) !== padding) seen.push(padding)
        requestAnimationFrame(look)
      }
      look()
      Object.assign(window, { seen })
    })
    const next = style.replace(".title", ".dish-title").replace("12px", "36px")
    await app.edit("src/look.css", style, next)
    await page.waitForTimeout(5000)
    const seen = await page.evaluate(() => (window as unknown as { seen: string[] }).seen)
    const told = (await app.trail()).join("\n")
    expect(seen, told).toEqual(["12px", "36px"])
    expect((await tagsNow(page)).join()).toContain("Claude")
  })
})

test("Y10 two late edits that arrive together", async ({ page }) => {
  const slow = `import { defineConfig } from "vite"
import react from "@vitejs/plugin-react"
const slow = {
  name: "slow",
  configureServer(server) {
    server.middlewares.use((request, response, next) =>
      setTimeout(next, /(App|Side)\\.tsx\\?t=/.test(request.url) ? 6000 : 0),
    )
  },
}
export default defineConfig({ plugins: [react(), slow] })
`
  const files = {
    "vite.config.ts": slow,
    "src/App.tsx": `import { Side } from "./Side"\n${appWith("<h1>Lunch is ready</h1><Side />")}`,
    "src/Side.tsx": "export const Side = () => <p>Open until three</p>\n",
  }
  await running("two late", files, page, async (app) => {
    await app.edit("src/App.tsx", "Lunch is ready", "Dinner is ready")
    await app.edit("src/Side.tsx", "Open until three", "Open until nine")
    await expect(page.getByText("Open until nine")).toBeVisible({ timeout: 15_000 })
    await page.waitForTimeout(1500)
    const shown = (await app.trail()).filter((line) => /shown: /.test(line)).join()
    const places = [...shown.matchAll(/shown: (\d+)/g)].reduce((sum, [, n]) => sum + Number(n), 0)
    expect(places, shown).toBe(2)
  })
})
