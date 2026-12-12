# Birthday Studio Design System (Atelier Edition)

Distilled from **Hallmark** (anti-AI-slop gates), **Taste Skill** (editorial art direction & composition), **Jakub's Skills** (`better-ui`, `better-typography`, `better-motion`), and **UI/UX Pro Max**.

## 1. Art Direction (Design Lead)
A tactile Japanese-Chinese letterpress stationery atelier (`纸墨手账工坊`): warm cotton-paper surfaces with subtle paper grain, deep espresso ink, muted wax-seal berry rose, champagne gold hairlines, asymmetric editorial typography, and interactive keepsake specimens—never generic SaaS card grids or puffy rounded pills.

## 2. Anti-AI-Slop Rules Enforced (Hallmark & Taste Skill)
- **No eyebrow spam**: Do not place tracked uppercase English eyebrows above every section heading.
- **No pulse-dot hero pills**: Use editorial colophon typography instead of floating SaaS announcement badges.
- **No generic 3×2 equal feature card grids**: Use an asymmetric Book Table of Contents + sticky live specimen stage.
- **No single-word highlighter smears** or fake inflated metrics.
- **No default unstyled browser blue links** (`#0000ee`).

## 3. Surface, Border & Shadow Rules (Jakub `better-ui`)
- Layered optical ring shadows replace crude dark borders and muddy drop shadows:
  - `--ring-subtle`: `0 0 0 1px rgba(45, 36, 32, 0.08), 0 1px 2px rgba(45, 36, 32, 0.04)`
  - `--ring-elevated`: `0 0 0 1px rgba(45, 36, 32, 0.08), 0 2px 4px rgba(45, 36, 32, 0.04), 0 14px 34px -10px rgba(45, 36, 32, 0.10)`
- Keep `border: 1px solid transparent` on ring-shadowed surfaces for Windows Forced-Colors mode.
- Architectural radii: `4px` / `6px` / `10px` / `14px` with concentric nesting (`inner = outer - padding`).

## 4. Typography & Motion Rules (Jakub `better-typography` & `better-motion`)
- Serif Display: `"Cormorant Garamond", "Noto Serif SC", "Source Han Serif SC", "Songti SC", Georgia, serif`
- UI Sans: `"Noto Sans SC", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei UI", system-ui, sans-serif`
- `font-synthesis: none`, `tabular-nums` on all prices/KPIs/counters, `text-wrap: balance` on headings.
- Tactile press feedback (`transform: scale(0.975)`), smooth deceleration `cubic-bezier(0.22, 1, 0.36, 1)`, composite-only animations, full `prefers-reduced-motion` support.
