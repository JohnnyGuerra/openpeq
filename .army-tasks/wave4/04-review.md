# Review Task (Wave 4): Web UI Wiring, XSS Safety, Accessibility & Double-EQ Guard

Inspect ONLY `CONTRACT.md`, this file, and targeted sections of:
- `dac-peq-manager/web/index.html` (`selSweepSignal`, `musicAuditionPanel`, `lblFitAccuracy`, cache-bust query strings)
- `dac-peq-manager/web/styles.css` (end of file)
- `dac-peq-manager/web/app.js` (new helper functions and handlers)

Keep it fast (<=8 turns). Verify:
1. All 16 new IDs from `CONTRACT.md` exist once in `index.html`, with native `<button>`, explicit `<label for=...>`, `aria-live="polite"`, and `aria-pressed`.
2. Zero new `innerHTML`, `outerHTML`, `insertAdjacentHTML`, `document.write`, `eval`, `alert`, `confirm`, or `prompt` calls in `app.js` / `index.html`. Dynamic filenames, warnings, and fit metrics use `textContent`.
3. Uploaded music file size is capped (`<= 100 MB`), and captured audio stays strictly in RAM.
4. `isMoondropGen1Dsp` checks and Double-EQ Guard remain intact.

End with exactly `VERDICT: PASS` or `VERDICT: ISSUES_FOUND`.
