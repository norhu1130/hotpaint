# Test inputs

Copy [Hero.tsx](Hero.tsx) into a disposable App Router playground and render it from app/page.tsx. Start each scenario from the pristine fixture at a 1280 × 800 viewport. Run one file edit at a time, then repeat as a burst. Restore the file after each test. The test runner must drive real file writes and wait for visible outcomes.

| ID | Single replacement | Expected evidence |
|---|---|---|
| H1 | Build faster → Build something amazing | One text action on the heading |
| H2 | flex-start → flex-end | Button moves right by more than 4 px |
| H3 | #171717 → #4F46E5 | One button style cue |
| H4 | fontSize: 40 → fontSize: 56 | Heading is focal, no drag on displaced siblings |
| H5 | Build faster → 더 빠르게 만들기 👩🏽‍💻 | No broken grapheme |
| H6 | Apply H1, H2 and H3 in one save | Latest values, bounded queue |

[events.json](events.json) contains reduced synthetic hook input pairs for adapter tests. Replace the fixture path with the temporary consumer's absolute path at runtime. The first pair describes H1. The second pair is a failure test with no file write. These fixtures cannot establish real agent integration.

For a manual live run, first restore the fixture. Ask Claude Code in the consumer root to “Use Edit to replace only the visible heading Build faster with Build something amazing in Hero.tsx. Leave everything else unchanged.” Then ask it to “Change only the CTA container alignment in Hero.tsx from flex-start to flex-end using Edit.” Capture before, during and after states.
