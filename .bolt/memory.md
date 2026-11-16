# Project memory

## Product intent & audience

- Internal energy management tool for tracking electricity consumption, invoiced kWh, and calculated losses across multiple electricity meters.
- Specific company tracked: Виена Реал Естейт Видин.
- Likely audience: facility/property managers verifying billed consumption against measured readings.

## Brand personality & voice

- User communicates in Bulgarian; respond in Bulgarian.
- Explanatory, precise, data-driven tone — show formulas and intermediate numbers.

## Visual design & UX direction

- Vite + React with JSX, Tailwind CSS, Lucide React icons; `@/` path alias to `src/`.
- Production-quality, non-cookie-cutter UI per global prompt.
- Likely needs: tabular data display for meters/readings, month selection, formula breakdown views, missing-reading indicators.

## Decisions, constraints & rationale

- **Loss formula:** `Loss % = (invoiced kWh / measured kWh - 1) × 100`
- **Net consumption per meter:** `(current reading − previous reading) × coefficient + correction`; sub-meters already accounted for.
- Invoiced kWh taken once from network + supplier invoices (e.g., October 2026 = 19 225 kWh).
- Missing monthly readings excluded from sum; flagged to user as actionable.
- Invoice month stored as text (e.g., `"2026-10"`), not a date type — queries must match text format.
- Do not install UI/icon/theme packages beyond built-in stack (Tailwind + lucide-react).

## Open questions & assumptions

- Database schema (table names, company identifiers) discovered at runtime via queries — no fixed assumptions yet.
- Whether missing-reading meters should default to estimated values vs. excluded.
- Whether multiple companies/firms exist beyond Виена Реал Естейт Видin.
- How corrections are sourced and entered per meter.