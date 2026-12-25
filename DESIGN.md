# Stockwell design rules

How Stockwell looks, so every new screen matches the rest. The app's tokens live at the top of
`src/ui/styles.css`; the public pages (`src/console/public/site.css`) and the console use the same values.

## Direction

A quiet, precise ledger. Staff come from TallyPrime, so the structure stays Tally's: Gateway menu in the
middle, keys down the right, amber bar on the highlighted line, Enter to move, Esc to go back. On top of that,
the finish of modern business software: hairline borders, one type family, tabular numbers, small radii, very
little colour.

Not wanted: gradient text, glowing blobs, endless floating or bobbing, 3D tilts, fake window buttons, emoji
icons, animated money amounts (an accountant must read the exact figure at once).

## Tokens

| What | Value |
|---|---|
| Font | Inter 400/500/600/700, with `cv05` and `cv08` (clear l, I, 1). Amounts use `tabular-nums`. |
| Base size | 13 px in the app, 16 px on the public pages |
| Navy (structure) | `#1d3557`, darker ink `#13233b`, hover `#2a4a75` |
| Amber (you are here) | `#f2b33d`, soft `#fdf3dc`. Only for the selected line, focused field and the main call to action on the public pages. |
| Red / green | Only for meaning: overdue, error, saved, paid. |
| Text greys | Muted `#5d6877`, faint `#647080` (labels, breadcrumbs, hints). Nothing lighter for text: both read at least 4.5:1 on white and on the page. |
| Page / surface | `#f6f5f1` page, `#ffffff` panels, `#f8f9fb` table heads and footers |
| Lines | `#e1e4e9`, stronger `#cdd3db`, inside tables `#eef0f3` |
| Radius | 10 px panels and cards, 6 px buttons and inputs, 4 px key caps and chips (nested corners line up) |
| Spacing | 4 px grid |
| Depth | Borders first. `--shadow-xs` on panels, `--shadow-lg` only on things that float (pickers, dialogs, Go To, toasts). |
| Focus | Amber fill on data-entry fields (Tally habit); a 3 px navy ring elsewhere. |

## Parts

- **Keys** are shown as key caps (`<kbd>`, or `.k` in the key bar): white, 1 px border, 2 px bottom border.
- **Labels** over cards, table heads and section titles: 10.5–11 px, 600, uppercase, 0.06–0.1 em tracking, muted.
- **Tables**: rounded panel, sticky head, numbers right-aligned, total row on a light ground with a top rule.
- **Toasts** (Sonner): dark, at the top over the title strip, where they cover nothing that can be clicked or read for totals.
- **Loading**: a grey skeleton in the screen's shape (`components/Skeleton.tsx`), never a bare "Loading…".
- **Go To (Alt+G)** is a command palette: search, grouped list, key hints in the footer.

## Motion

After Emil Kowalski: short (120–220 ms), ease-out `cubic-bezier(.23, 1, .32, 1)`, only opacity and transform,
buttons press to 0.97. Things enter once and then sit still. Everything stops for `prefers-reduced-motion`.

## Weight

No UI libraries beyond React and Sonner, no CSS framework, no icon font. Inline SVG for icons. Fonts are
served from Stockwell's own address. Keeps the pages light and the Cloudflare free plan comfortable.
