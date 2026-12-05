# Changes

## 0.1.3

- Other extensions can tell Look Up (Ctrl+F1) what's under the cursor in their language
  (`registerLookupProvider` in the API), so it opens the right entry: BASIC's `LOAD` rather than the kernal's.
- Look Up opens the reader beside your code even when the reader was in the same group, rather than covering the
  code.

## 0.1.2

- The icon's label is the same size as on the other BitMagic extensions' icons.

## 0.1.1

- The icon now matches the other BitMagic extensions'.

## 0.1.0

The first version.

- The Commander X16 Programmer's Reference Guide in a reader tab: back and forward, links between
  chapters, a chapter list, an outline of the page, search, and find in page. It reopens where you
  left it.
- The contents in an **X16 Reference** view, under the **BitMagic X16** button in the activity bar.
- **Search the X16 Reference** as you type: names, addresses and words.
- **Look Up in the X16 Reference** (Ctrl+F1) for the word under the cursor: KERNAL and math library
  routines, BASIC keywords, VERA registers, memory addresses and 65C02 instructions.
- `#x16docs` in Copilot Chat and agent mode.
- The docs are downloaded from x16-docs on GitHub when first needed: master by default, or the latest
  release, or a particular one. Checked for updates once a day.
- An API for other extensions (lookup, search, hover text, show), and ways for them to add their own
  docs, their languages for Look Up, and their views to the BitMagic X16 button.
