# Architecture

Hotpaint is one npm package that runs in three places: in the dev server, in the hooks of a coding agent, and in the page.

```mermaid
flowchart TD
  Agent["Coding agent"] -->|edits| Files["UI files"]
  Agent -->|"tool begins and ends"| Hook["Hook"]
  Hook --> Bridge["Bridge"]
  Files -->|watched by| Bridge
  Files --> Server["Dev server of Next.js or Vite"]
  Server -->|"hot update"| Page["Page"]
  Bridge -->|"who, when, fingerprints"| Client["Client in the page"]
  Page -->|"measured before and after"| Client
  Client --> Overlay["Cursor, outline and note"]
```

1. The **hook** says that a tool of an agent began or ended. It does not say what the tool did.
2. The **bridge** watches the UI files. When one changes, it decides whose change that is from the time and the named file, and sends the page fingerprints of the words and class names that changed.
3. The **client** measures the page before and after each change. It finds the elements that differ, and picks the ones that the edit explains.
4. The **overlay** plays that change. The page itself is already in its new state. A copy or a paused animation shows the old look until then.

[EVENT_PROTOCOL.md](EVENT_PROTOCOL.md) has the messages between these parts and the rules for whose edit it is.

## Rules that hold everywhere

- A failure of Hotpaint must not stop the app, the dev server or the agent. A hook always ends without an error.
- Nothing leaves the computer. Prompts, commands, file contents and paths are not passed on by a hook, and the page never gets the changed text from the bridge.
- No code of Hotpaint is in a production build.
- Nothing is written to the elements of the page. The overlay has a shadow root of its own, and what it holds in place is held by animations that end.
- `remove` takes out only what `init` put in. Parts that somebody edited since are left and listed.
- When the client is not sure, it shows a plain outline or nothing. A wrong name is worse than a missing cue.

## Where things are

| Path                                                     | What it does                                                                                                                           |
| -------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| `src/cli/{index,init,remove,doctor,dev,run}.ts`          | The commands                                                                                                                           |
| `src/cli/{frameworks,vite,nuxt}.ts`                      | How the page of each framework loads Hotpaint, and the edits of its config                                                             |
| `src/cli/{agents,above}.ts`                              | The hook files of each agent, in the app and at the top of its repository                                                              |
| `src/cli/{managed,manifest}.ts`                          | What Hotpaint owns inside of the user's files, so that it can be taken out again                                                       |
| `src/hooks/{hook,reduce,deliver,opencode}.ts`            | The hook of all agents, what it keeps of a payload, its way to the bridge, and a plugin                                                |
| `src/server/{bridge,discovery}.ts`, `src/cli/open.ts`    | The local server, and how hooks find it                                                                                                |
| `src/server/{watch,tree,files,packages,tokens}.ts`       | Changes of the UI files, in the app and in shared packages, and what changed in them                                                   |
| `src/server/{journal,owners}.ts`                         | The recent changes, and whose each of them is                                                                                          |
| `src/vite`, `src/nuxt`                                   | The plugin for Vite, which holds the bridge, and the module for Nuxt that adds it                                                      |
| `src/runtime/{client,connection,observer,edits}.ts`      | Start in the page, the socket, and which change of the page belongs to which edit                                                      |
| `src/runtime/{meter,snapshot,outside,frames}.ts`         | When the page is measured, what is measured, and what changed out of view                                                              |
| `src/runtime/{matcher,diff,layout,wholes}.ts`            | Pairs the elements of two measurements, tells what was edited from what only moved along, and joins the parts of a new or removed item |
| `src/runtime/{witnesses,rules,noise}.ts`                 | What the page rewrote, which style rules changed, and what changes by itself                                                           |
| `src/runtime/{missed,lookback,steps,visits,tour}.ts`     | Edits that nobody saw, on this page and on others, and their replay                                                                    |
| `src/runtime/ledger.ts`                                  | How each edit of an agent ended. Those that were not found are counted next to the button                                              |
| `src/overlay/{queue,recipes,describe,timing}.ts`         | Which cue plays for a change, when, and with which note                                                                                |
| `src/overlay/{travel,facsimile,typing,move,style}.ts`    | The old look, and the way from it to the new one                                                                                       |
| `src/overlay/{root,cursor,selection,settings}.ts`        | The parts that are drawn, and the two buttons                                                                                          |
| `src/review/{index,base,serve}.ts`                       | `hotpaint review`: the old version in a temporary worktree, and both dev servers                                                       |
| `src/review/{chrome,visit,page,align,compare,rewind}.ts` | Opens the pages in Chrome, compares them, and turns the new one back                                                                   |
| `src/review/{film,webp,report}.ts`                       | The animation and the report                                                                                                           |
| `action.yml`, `action`                                   | The GitHub Action around `hotpaint review`                                                                                             |
| `playground`                                             | Small apps that the tests copy                                                                                                         |

## How the page loads Hotpaint

- **Next.js.** `hotpaint dev -- next dev` starts the bridge and then Next.js. A marked import in `instrumentation-client`, inside a check for development, loads the client. The page learns the port and the run from `NEXT_PUBLIC_HOTPAINT_PORT` and `NEXT_PUBLIC_HOTPAINT_RUN`. The private key of the hooks is never there.
- **Vite.** The plugin `hotpaint/vite` starts the bridge inside the dev server. It adds the client twice with the same address, so the page loads it once: in the HTML that Vite writes, which is the earliest moment, and behind `/@vite/client`, which every page of a Vite dev server loads, also when a server renders the HTML.
- **Nuxt.** The module `hotpaint/nuxt` adds that plugin. Vite runs inside another server there and has no port of its own, so the bridge learns it from the first request for the client.

## The bridge

It listens on a free port of `127.0.0.1`. What a hook needs to find it is in a folder for this user only: the port, the private key, the app and the repository around it. A hook that runs at the top of a repository reports to every running app below, and each leaves out the files that it does not watch. A second dev server for the same app is refused.

The page has to present an allowed origin and the identifier of the run. When the bridge cannot start, the app runs without Hotpaint.
