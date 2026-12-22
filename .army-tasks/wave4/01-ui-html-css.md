# Task 01 (Wave 4): Update `web/index.html` & `web/styles.css`

- **Role:** `ui_html_css`
- **Allowed Files:** `dac-peq-manager/web/index.html,dac-peq-manager/web/styles.css`
- **Scope Rule:** Read ONLY `CONTRACT.md`, this file, `web/index.html` lines 1-25, 312-365, 624-640, 775-795, and `web/styles.css` lines 1540-1591. Do NOT browse other files.

## Requirements
1. **`dac-peq-manager/web/index.html`:** Apply every exact change listed in `CONTRACT.md` (cache-bust `styles.css?v=16` and `app.js?v=20261221_01`, `#selSweepSignal`, `pink13` option in `#selAxisPreviewMode`, `#btnMarkEarPeak`, `#musicAuditionPanel` with all 12 IDs, `#lblFitAccuracy` in `#autoeqGuardrailsPanel`, footer link to `EduardR02/unveil-eq`). Preserve ALL existing IDs unchanged!
2. **`dac-peq-manager/web/styles.css`:** Append `.music-audition-panel`, `.music-audition-controls`, `.music-ab-group`, `:focus-visible` outline styles, and responsive flex/grid rules matching existing dark/light CSS variables.
3. Never add `innerHTML` / inline event handlers (`onclick=`).
4. Reply with a one-line summary and stop.
