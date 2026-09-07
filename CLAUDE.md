# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Commands

Vitest coverage is limited to the timesheets pay-calculation engine, template resolution, and PDF export (`lib/timesheets/*.test.ts` / `lib/timesheets/print/*.test.ts` — no config file, uses Vitest defaults). Nothing else in the app has tests, and CI (`.github/workflows/ci.yml`) only runs lint/typecheck/build — `npm run test` is **not** part of CI, so run it locally whenever touching `lib/timesheets/`. Validate changes elsewhere with `npm run typecheck` and `npm run lint`. To run a single test file: `npx vitest run lib/timesheets/calculation.test.ts`.

### Database migrations

Schema changes go through the Supabase CLI — `supabase/migrations/` is the source of truth, never the Dashboard. The full workflow, auth setup, and the do-not-re-run rules live in the `supabase-migrations` skill; invoke it before touching the schema.

---

## Architecture

**CrewBooklet** is a film production crew management app. Stack: Next.js 16 (App Router), TypeScript strict, Tailwind CSS 4, shadcn/ui + Radix, Supabase (PostgreSQL + RLS), Zustand, Vercel.

### Data flow

```
Supabase DB → SupabaseService (static class) → Zustand stores → React components
```

- `lib/types/models.ts` — the domain type/enum source of truth (`Person`, `Organization`, `Project`, `Invoice`, `ProjectCalendar`, the status enums, …). Timesheet types are the exception: they live in `lib/timesheets/types.ts` and are re-imported here, so the pure calculation engine stays free of app-wide imports.
- `lib/services/supabase-service.ts` — all DB operations in one static class. Never query Supabase directly from components.
- `lib/stores/` — one Zustand store per domain (people, projects, organizations, invoices, calendar, timesheets, project-assignments, job-types, auth). Stores call `SupabaseService` and hold client-side state.
- `lib/supabase/client.ts` — browser client (used by service layer). `lib/supabase/server.ts` — SSR client (API routes). `lib/supabase/admin.ts` — service-role client (admin API only).
- `proxy.ts` — **Is active.** In Next.js 16, `middleware.ts` was renamed to `proxy.ts` as the framework convention (a root-level `proxy.ts` exporting a named `proxy` function plus `config.matcher` is auto-detected and run on every matched request — confirmed by `ƒ Proxy (Middleware)` in `next build` output). It validates the Supabase session server-side (`getClaims()` — validated locally against the project's asymmetric JWT signing keys, no Auth-server round-trip), redirects unauthenticated requests to `/login`, exempts the public `/api/calendar/[token]` ICS endpoint and the auth pages, and redirects non-admins away from `/admin`. Auth is therefore enforced **both** server-side here **and** client-side by `MainLayout`/`AuthProvider` — not client-side only.

### Settings page

`/settings` (`components/settings/settings-shell.tsx`) is the unified settings hub. It shows three sections, with admin-only sections hidden from non-admins:
- **General** — user preferences (language switcher backed by `user_settings` DB table via `useUserSettings()`).
- **Admin: Users** — lists all Supabase users, lets admins change roles. Backed by `/api/admin/users` (GET + PATCH), which uses `createSupabaseAdminClient` (service-role key) to read/write `app_metadata.role`.
- **Admin: Job Types** — CRUD for the database-driven job type list via `useJobTypesStore`.

`/admin` is a legacy redirect: admins land at `/settings?section=admin-users`, everyone else at `/settings`. The `/api/admin/*` routes still enforce admin-only access independently.

### Auth & permissions

`AuthProvider` (`components/providers/auth-provider.tsx`) runs at root, calls `useAuthStore.initialize()` and pre-fetches job types. `MainLayout` redirects unauthenticated users to `/login`.

User role is in `app_metadata.role` (Supabase). Use `usePermissions()` from `lib/hooks/use-permissions.ts` to gate UI — it returns `{ canCreate, canEdit, canDelete, isAdmin, isViewer }`.

| Role | Read | Create / Edit / Delete | Admin panel |
|---|:---:|:---:|:---:|
| `admin` | ✓ | ✓ | ✓ |
| `user` | ✓ | ✓ | |
| `viewer` | ✓ | | |

Roles live in `app_metadata` (service-role protected — users cannot self-promote). The first admin must be set via Supabase Dashboard → SQL Editor or the admin API directly.

### Page pattern

All pages are `'use client'`. Each domain page (`/people`, `/projects`, `/organizations`, `/invoices`) follows the same master-detail pattern:
- Top: `<PageHeader>` with title, count, search, and primary action
- Middle: filtered list using compact list-item components
- When an item is selected: detail pane takes over the whole content area
- Detail panes use 1000ms debounce auto-save — **no explicit save buttons**

On desktop the detail pane renders inline (full content area). On mobile, `*-detail-drawer.tsx` files (people, orgs) and `*-detail-panel.tsx` files (projects, invoices) check `useIsMobile()` and delegate to the corresponding `*-mobile-detail.tsx` component, which uses `MobileEntityDetailLayout` for a full-screen overlay experience.

People, projects, and organizations (not invoices, which still use a flat `.section-card` layout) build their desktop detail pane from the `components/detail/` slide system instead of one long scrolling column: `<DesktopDetailSnapCanvas>` wraps a horizontally snap-scrolling sequence of `<DetailSlide tabLabel="...">` panes (each slide holding one or more `<DetailFrame title="...">` cards), with a tab bar for jumping between slides. Import from the `components/detail` barrel (`@/components/detail`), not individual files.

Add-dialogs (e.g., `AddPersonDialog`) use plain `useState` for form state — no `react-hook-form`.

#### Cross-entity drill navigation

Pages support navigating to a related entity from within a detail pane (e.g., clicking a project link from a person's detail). This is handled via a `DrillTarget` union state in the page component:

```tsx
type DrillTarget = { type: 'project'; item: Project } | { type: 'org'; item: Organization };
const [drillTarget, setDrillTarget] = useState<DrillTarget | null>(null);
```

When `drillTarget` is set, it renders the target entity's detail pane instead of the primary selection. Closing the drilled pane returns to `null`, which restores the primary detail.

### Job types

Job types are **database-driven**, not purely static. `useJobTypesStore` holds `JobTypeRecord[]` (from DB — `id`, `name`, `category`, `sort_order`) fetched on app load. The static `JobType` enum in `lib/types/models.ts` is a reference/fallback only; always use `useJobTypesStore` when rendering job type options in forms. The store exposes `getCategoryForJob(name)` and `getDepartmentForJob(name)` helpers.

### Invoice printing

Invoice PDF is rendered at `/invoices/[id]/print` (a separate print-optimized page). Triggered via `window.open(...)` from the detail panel; the browser's native `window.print()` produces the PDF — invoices don't use `jspdf` / `pdf-lib` (that dependency exists only for timesheets, see below). Invoice total calculations (net, VAT, gross, aconto deductions) live in `lib/invoice/totals.ts` — use those helpers rather than re-deriving in components.

### Aconto, storno, and revision invoices

**Aconto** (advance payment): `is_aconto: true` marks an advance invoice. Final invoices deduct acontos via the `invoice_aconto_applications` table (snapshots the source amount/number/date at link time). The legacy `aconto_invoice_ids` array field on `Invoice` is deprecated — read `aconto_applications` instead.

**Storno** (Rechnungskorrektur): a cancellation invoice linked via `storno_invoice_id` on the original and `storno_reason` / `storno_date` on the storno record. Status `StornoInvoice` / `RevisionDraft`.

**Revision**: a corrected replacement invoice linked via `revision_of_invoice_id` (points back to the original). `revision_sequence` tracks the revision number (1 = first revision); invoice numbers get `-rev` / `-rev-01` suffixes. When creating a revision, copy the original's aconto applications via `SupabaseService.copyAcontoApplicationsForRevision`.

### Timesheets

`/timesheets` (`lib/stores/timesheets-store.ts`, `components/timesheets/`) implements weekly pay calculation for film crew under the German **TV FFS (ver.di) Gagentarifvertrag 2024–2026**. The domain is split from the rest of the app:

- **Calculation engine** (`lib/timesheets/`) is pure, framework-free TypeScript — no Supabase/React imports — so it's independently unit-tested (`calculation.test.ts`, `week-result.test.ts`, run via `npm run test`). Don't reach into it from components; go through `calculateWeek` / the exported types in `lib/timesheets/types.ts`.
- **`ruleset.ts`** builds a fully-resolved `Ruleset` from a `Timesheet` DB row. `calc_mode: 'full_tarif'` hard-codes the contract defaults (`TV_FFS_DEFAULTS`); `calc_mode: 'custom_tarif'` starts from the same defaults and layers the per-timesheet JSONB overrides in `timesheets.custom_rules` (`CustomRulesOverride`) — e.g. toggling `weeklyOtEnabled` off or changing surcharge percentages. Never hard-code a TV FFS number in a component — read it from the resolved `Ruleset`.
- **`calculation.ts`** computes one `DayResult` per entry (daily OT bands, night/Saturday/Sunday/holiday surcharges, per-diem eligibility vs. `homeBase`, ArbZG § 5 / TV FFS § 5.8 rest-period violations). Note per diem is **not** a purely per-day figure: an `auto` day's full (€28) vs. partial (€14) rate depends on the away-from-home days either side of it (§ 9 Abs. 4a EStG — only a day between two overnight stays is worth the full rate), so `calculateWeek` resolves a `TripDayPosition` per day via `resolveTripPositions` and passes it into `calculateDay`; calling `calculateDay` standalone treats the day as a self-contained day trip and also aggregates a week into `WeekResult` via `calculateWeek` (weekly OT bands stack on top of, and are separate from, the day-type surcharges — see the comment block in `types.ts`). `week-result.ts` is a thin wrapper (`computeTimesheetWeekResult`) that builds the resolved `Ruleset` + holiday set + per-day inputs and calls `calculateWeek`. All money is integer euro-cents; hourly rate is `weeklyRateCents / 50` (standard) or `/ 40` (reduced) per § 5.7.1; base pay is proportional to actual billed minutes, not flat/capped, subject to the (overridable) 10h daily-minimum floor.
- **`holidays.ts`** / **`location.ts`** resolve German public holidays and `Bundesland`-dependent rules per entry.
- Each `TimesheetEntry` (one row per day) can override the timesheet-level `daily_minimum_8h` via `daily_minimum_override` (`null` = inherit).
- UI: timesheets are clustered by project + week (`timesheet-project-cluster.tsx` / `timesheet-project-tab.tsx`), edited in a week grid (`timesheet-week-grid.tsx`) with per-day expandable settings, and a separate `timesheet-estimate-panel.tsx` projects pay before entries are finalized. `AddTimesheetDialog` offers "copy settings from" an existing sibling timesheet on the same project (rate, calc mode, per-diem, custom rules) — a one-time snapshot copy into form state, not a live link; deliberately doesn't use the unused `project_timesheet_defaults` DB table.
- **PDF export** is *not* the `window.print()` pattern invoices use. `GET /api/timesheets/[id]/pdf` (`app/api/timesheets/[id]/pdf/route.ts`) calls `generateTimesheetPdf` (`lib/timesheets/print/generate-pdf.ts`), which uses `pdf-lib` to import a stored template PDF's page 1 unchanged and overlay computed values at fixed coordinates, producing a pixel-exact Stundenzettel; tested via `generate-pdf.test.ts`. `pdf-lib` in `package.json` exists solely for this — invoices don't use it.
- **Printed forms are a registry, not a branch.** Two forms ship: `default` (the original Stundenzettel — `template.pdf` + `coordinates.ts` + `template-default.ts`) and `wbfilm` (Wiedemann & Berg — `wbfilm-template.pdf` + `wbfilm-coordinates.ts` + `template-wbfilm.ts`). Each module exports a `TimesheetPdfTemplate` (source PDF path, download file stem, `render()`) and is registered in the `TEMPLATES` map in `generate-pdf.ts`; the generator itself stays form-agnostic (load → embed fonts → scrub template metadata → `render()` → save). Adding a third form means adding a module plus a registry entry — never an `if (template === …)` inside the generator. The two forms differ structurally, so shared geometry helpers don't apply blindly: the default page is portrait with `/Rotate 90` (axis swap + rotated text), WBFilm is native landscape with rotation 0.
- **Which form a sheet prints on is resolved at export time, not stored on the timesheet:** `resolveTimesheetTemplate(projectTemplate, orgTemplate)` in `lib/timesheets/types.ts` = project override ?? client organization default ?? `'default'`. The client organization sets its house form (`organization-detail-drawer.tsx`), a single project may override it (`project-detail-panel.tsx`, `NULL` = inherit), and picking a form in `AddTimesheetDialog` writes back to the **project**, not the sheet — so every timesheet on a project exports identically. `TimesheetTemplateId` / `TIMESHEET_TEMPLATE_IDS` / `TIMESHEET_TEMPLATE_LABELS` deliberately live in `lib/timesheets/types.ts` rather than `print/templates.ts`, so client components can import them without pulling `pdf-lib` and `node:path` into the browser bundle. Template labels are product names — never translated.
- Status flow: `draft` → `submitted` → `approved` (`TimesheetStatus`).

### Calendar ICS feed

`/api/calendar/[token]` is a **public** endpoint (no auth, bypassed in middleware) that serves an ICS file for a shared `ProjectCalendar`. The `share_token` on `ProjectCalendar` acts as the bearer credential.

`/calendar/print` is a third, separate print path: `PrintDialog` (`components/calendar/print-dialog.tsx`) collects a month plus a set of calendar ids and `window.open`s them as query params; the page fetches its own data client-side and relies on `window.print()`. So the app has three unrelated print mechanisms — invoice print page (`window.print()`), calendar print page (`window.print()`), and timesheet PDF (`pdf-lib`, server-rendered). Don't generalise one into the others.

### Internationalisation (i18n)

The app ships in German (default) and English via [`next-intl`](https://next-intl.dev). Locale is **cookie-based** (`cb_locale`) — no `/de` / `/en` route segments — so existing URLs stay stable across languages.

- **Config:** [`i18n/routing.ts`](i18n/routing.ts) (locale list, cookie name, default) + [`i18n/request.ts`](i18n/request.ts) (reads the cookie server-side, loads `messages/<locale>.json`).
- **Provider:** [`app/layout.tsx`](app/layout.tsx) is now an async server component that fetches the locale and wraps everything in `<NextIntlClientProvider>`. All client components below can `useTranslations(...)` directly.
- **Switcher:** lives inline in [`components/settings/general-section.tsx`](components/settings/general-section.tsx) (Settings → General), not in the sidebar. Writes both the `cb_locale` cookie (read by `next-intl` at render time) **and** `user_settings.app_language` in the DB (via `useUserSettings()`) so the preference persists across devices. Triggers `window.location.reload()` to refresh server-rendered messages.
- **Translation files:** [`messages/de.json`](messages/de.json) and [`messages/en.json`](messages/en.json). Keys are organised by domain (`common`, `navigation`, `auth`, `dashboard`, `people`, `projects`, `organizations`, `invoices`, `invoicePdf`, `calendar`, `timesheets`, `admin`, `search`, `settings`, `feedback`, plus enum dictionaries `assignmentStatus`, `departments`, `gender`, `languages`, `roles`). Both files must keep the same key shape.
- **Status badges** in [`components/ui/status-badge.tsx`](components/ui/status-badge.tsx) translate their *labels* but keep the colour classes keyed on the raw enum value, so colours never change across locales.

#### Jobs / roles are data, not UI

Job titles, custom job names, person/org/project names, addresses, IBANs etc. are **never** translated — they're stored exactly as the user entered them. Only the surrounding labels (`Job`, `Add job`, `No job assigned`, `Department`, …) come from the dictionary. Status enums follow the same rule: stored values (`PRODUCTION`, `paid`, `Booked`, …) are unchanged; their displayed labels live under `projects.status.*`, `invoices.status.*`, `assignmentStatus.*`.

#### Invoice PDFs: `document_language` is frozen at finalization

The invoice PDF route ([`app/invoices/[id]/print/page.tsx`](app/invoices/[id]/print/page.tsx)) does **not** use the current app locale. It resolves [`invoice.document_language`](lib/i18n/document-language.ts) (added by migration [`20260517071611_invoice_document_language.sql`](supabase/migrations/20260517071611_invoice_document_language.sql)) and wraps the print render in its own `<NextIntlClientProvider locale={docLocale} messages={…}>`. This is so issued PDFs don't silently change language when a user switches the app later.

- New drafts pick up the current app locale (set by [`AddInvoiceDialog`](components/invoices/add-invoice-dialog.tsx)).
- Drafts with `document_language` still NULL fall back to the current app locale via [`resolveInvoiceDocumentLanguage`](lib/i18n/document-language.ts).
- Once an invoice is finalised, its language is part of the audit trail and should not be rewritten.

The PDF-specific labels live under the `invoicePdf` namespace in the messages files — keep them separated from the regular UI namespace so PDF terminology can drift without affecting the live app strings.

#### Date / number / currency formatting

Use `useFormatter()` from `next-intl` (it picks up the current locale automatically). `react-big-calendar` is wired to both English and German `date-fns` locales in [`components/calendar/calendar-main.tsx`](components/calendar/calendar-main.tsx); its toolbar labels come from a `messages` prop derived from the `calendar` namespace.

#### Audit script

`node scripts/audit-i18n-hardcoded-strings.mjs` ([`scripts/audit-i18n-hardcoded-strings.mjs`](scripts/audit-i18n-hardcoded-strings.mjs)) scans `app/`, `components/`, and `lib/` for likely-untranslated JSX text and attributes. It's a tripwire, not a proof — but is useful before merging any PR that adds UI strings.

### Visual feedback overlay

`components/feedback/` provides a designer-style element inspector wired into `app/layout.tsx` via `<FeedbackProvider>`. It is dormant by default and only activates when the URL carries `?feedback=1`. When active, users can click DOM elements, attach notes via `FeedbackDialog`, and export the collected items as XML (`export-feedback.ts`). State persists to `localStorage` under `cb_feedback_items_v1`; sensitive inputs are filtered by `element-inspector.ts`. Only call `useFeedback()` from components rendered beneath this provider.

### `AssignmentStatus` enum key naming

The enum keys use German words (`Gebucht`, `Angefragt`, etc.) but the values are English display strings (`"Booked"`, `"Inquired"`, etc.). Always use the enum key in code; never hardcode the string value.

### Audit guide

`AUDIT.md` at the repo root is an operating manual for diagnosing the codebase, DB schema, data integrity, RLS, and accounting invariants. Consult it before any data-repair or schema-change work. It is read-only by design — repair operations require separate explicit approval. (Its own §2 inventory has drifted — it names `lib/stores/invoices-store.ts`, actually `invoice-store.ts`, and a `_legacy-migrations/` directory that no longer exists. Trust this file over that table.)

`AUDIT_LOG.md` is the append-only companion: one section per audit run, with the findings and their fix commits. `.audit/state.json` holds the machine-readable baseline (file hashes) so a later run can diff incrementally. Append to `AUDIT_LOG.md`; never rewrite past runs, and never edit `AUDIT.md` from an audit run.

`scripts/*.mjs` are standalone Node scripts run with `node scripts/<name>.mjs`, not part of the build. Most connect to Supabase with `SUPABASE_SERVICE_ROLE_KEY` straight from the environment, bypassing RLS and the service layer — `audit-*` / `check-*` / `inspect-*` / `probe-*` are read-only diagnostics, while `repair-broken-revision-invoices.mjs` **writes to production** and needs explicit approval before each run.

---

## Design system

### Reusable UI components

Shared primitives live in `components/ui/` (plus `components/layout/mobile-page-header.tsx` and the `components/detail/` barrel) — read the directory for the current set. What the files themselves won't tell you:

- **Pair `<PageHeader>` with `<MobilePageHeader>`** in every domain page — the first for desktop, the second for mobile.
- **Dead exports, kept deliberately:** `<FormSection>` (the `.section-card` CSS classes below are the live pattern), `<DetailTabs>`, `<ResizableBottomPane>`, and — from the `components/detail` barrel — `<DetailFrameSlide>`, `<DetailFrameCarousel>` and `<CompactEntityRow>`. None have a consumer anywhere. Don't assume they're load-bearing, and don't reach for them as "the existing pattern".

The dashboard (`/`, `app/page.tsx`) is a stats/summary page built from `components/dashboard/` (`StatCard`, `UpcomingEvents`, `RecentProjects`) on desktop and `MobileDashboardSection` on mobile — not part of the master-detail page pattern above.

### Form fields in detail panels

Detail panels wrap form sections in `<div className="detail-form-fields">` (or `section-card-body` via `FormSection`). A global CSS rule in `globals.css` upgrades inputs inside `.detail-form-fields` to 34px height and 13px font size — no need to override `h-7 text-xs` individually.

For form fields inside detail panes, continue using `h-7 text-xs` on individual inputs — the `.detail-form-fields` CSS override handles the visual upgrade. For new standalone forms (dialogs, add-forms), use `h-9` or `h-10` inputs directly.

### Section cards

Use `.section-card` / `.section-card-header` / `.section-card-body` CSS classes (defined in `globals.css`) for grouping related fields in detail panes. These produce a white card with a muted header bar.

```tsx
<div className="section-card">
  <div className="section-card-header">Personal</div>
  <div className="section-card-body space-y-1.5 detail-form-fields">
    {/* fields */}
  </div>
</div>
```

### Selected list row state

Use the `.list-row-selected` CSS class on list rows when selected. It applies a brand-blue tinted background and a 3px left accent bar. Do not use only `bg-blue-50`.

### Status colors

All status badges should use `ProjectStatusBadge`, `InvoiceStatusBadge`, or `AvailabilityBadge` from `components/ui/status-badge.tsx` instead of ad-hoc badge color classes.

---

## UI rules

### Never invent subheadlines or taglines

Do not add subtitles, taglines, or descriptive subheadlines (e.g. "Production management" under the brand, or "Overview of your crew, projects, and upcoming dates." under "Dashboard") that aren't explicitly requested or already present in the design. If a page or component only has a title in the spec, render only the title. Generated filler copy is removed on sight.

### No plain dropdowns for large option lists

**Never** use `<Select>` / `<SelectContent>` for lists with more than ~8 options.  
Use `<SearchableSelect>` from `@/components/ui/searchable-select` instead.

**SearchableSelect shows NO results until the user types.**

Must use `SearchableSelect`:
- Country fields (`FILM_COUNTRIES` — 34 options)
- `JobType` / role fields (40+ options)
- `OrganizationJobType` fields (20 options)
- `CrewDepartment` fields (19 options)
- Any entity selection (people, organizations, projects)

Plain `<Select>` is fine for:
- Gender (3), Language (5), ProjectStatus (6), AssignmentStatus (9)
- Any fixed list with fewer than ~8 options

```tsx
import { SearchableSelect } from '@/components/ui/searchable-select';

// Enum / constant list:
<SearchableSelect
  options={FILM_COUNTRIES.map(c => ({ id: c, label: c }))}
  value={country || null}
  onChange={(v) => setCountry(v ?? '')}
  placeholder="Search country..."
/>

// Entity (person / org / project):
<SearchableSelect
  options={people.map(p => ({ id: p.id, label: p.name, sublabel: p.jobs?.[0] }))}
  value={selectedPersonId}
  onChange={setSelectedPersonId}
  placeholder="Search person..."
/>
```

### Auto-save pattern

Detail views (person, org, project) use a 1000ms debounce auto-save.  
Do not add explicit save buttons to detail forms — changes save automatically.

### Page headers

Every main page must use `<PageHeader>` from `components/ui/page-header.tsx` instead of a plain toolbar `<div>`. Pass `title`, `subtitle` (count string), `search`, and `actions` props.

### Sidebar navigation

The sidebar (`components/layout/sidebar.tsx`) is 252px wide with white background. Nav items use `h-9 rounded-lg` and the active state applies `bg-primary/10 text-primary` with a 3px left shadow accent. Nav items are defined in `components/layout/nav-config.ts` (`primaryNavItems`) — update that file to add or remove routes, not `sidebar.tsx` directly. Each item can set `visibility: 'desktop-only' | 'mobile-only'` (filtered via `getVisibleNavItems`) — e.g. Invoices/Timesheets are desktop-only, Search is mobile-only (desktop uses the header search slot instead). `adminNavItems` is a deprecated empty export kept only so old imports still build; admin routes now live under `/settings`.

The sidebar has a three-state responsive model managed by `SidebarProvider` / `useSidebar()` from `components/layout/sidebar-context.tsx`: desktop-expanded, desktop-collapsed (icon-only), and mobile (full-width overlay). On mobile, `MainLayout` renders a `MobileNavBar` with a hamburger that opens the overlay. Use the breakpoint hooks from `lib/hooks/use-media-query.ts` for conditional rendering:

### Mobile component system

Full-screen mobile detail views (`*-mobile-detail.tsx`) are built from individual files under `components/mobile/` (imported directly, e.g. `@/components/mobile/mobile-entity-detail-layout` — there is no barrel re-export):

---

## Design principles

CrewBooklet already leans on a coherent visual language (shadcn/ui + Radix on Tailwind 4 — see Architecture) and the compact patterns documented above (`PageHeader`, `SearchableSelect`, `.section-card`, `.list-row-selected`, `DesktopDetailSnapCanvas`). This section is the reasoning behind those rules — Nielsen's usability heuristics plus a set of named perceptual/behavioral laws — so new UI decisions can be justified the same way instead of re-litigated per PR. When a new pattern doesn't fit anywhere below, extend an existing primitive in `components/ui/` rather than inventing a one-off.

### Nielsen's 10 heuristics, applied here

1. **Visibility of system status** — the current weak point: the 1000ms debounce auto-save (see below) gives zero visual feedback while pending or after it lands. Any new detail-pane field must surface save state (see Doherty/Zeigarnik below) instead of saving silently.
2. **Match between system and the real world** — job titles, statuses, IBANs, etc. are stored and shown verbatim (see "Jobs / roles are data, not UI"). Don't relabel domain terms just because a rewording seems clearer.
3. **User control and freedom** — every drill-in (cross-entity drill navigation, mobile full-screen detail) needs one obvious way back (same corner, every time). Don't rely on browser back as the only escape hatch.
4. **Consistency and standards** — enforced structurally, not by convention: `ProjectStatusBadge` / `InvoiceStatusBadge` / `AvailabilityBadge` instead of ad-hoc badge colors, `.section-card` instead of one-off card CSS, `SearchableSelect` above ~8 options. Extend these, don't fork them.
5. **Error prevention** — destructive actions (delete person/org/project, storno an invoice) need a confirm step. Because the auto-save pattern means there's no "cancel" once a field is edited, destructive/irreversible actions are the one place a modal confirm earns its interruption.
6. **Recognition rather than recall** — `SearchableSelect` sublabels (e.g. a person's job under their name) exist so users recognize the right entity instead of memorizing an ID. Keep adding a `sublabel` wherever a list could otherwise show ambiguous names twice.
7. **Flexibility and efficiency of use** — `AddTimesheetDialog`'s "copy settings from" a sibling timesheet is the model: a shortcut for repeat/power users that doesn't change the base flow for everyone else. Prefer more of these over a general "advanced settings" toggle.
8. **Aesthetic and minimalist design** — the "Never invent subheadlines or taglines" rule above is this heuristic directly: no filler copy competing with real data.
9. **Help users recognize, diagnose, and recover from errors** — validation errors (e.g. rest-period / ArbZG violations in timesheets) should surface inline next to the offending day/field in plain language, not as a toast that's gone in three seconds.
10. **Help and documentation** — mostly out of scope for internal tooling, but the timesheet calculation is genuinely non-obvious (per-diem trip-position logic, weekly vs. daily OT stacking). A `?` tooltip next to the estimate panel total beats a help page nobody will open.

### Named laws → CrewBooklet patterns

| Law | Already true here | What to do next |
|---|---|---|
| **Jakob's Law** | Master-detail (list + inline/slide-out detail), sidebar nav, top-right search + primary action in `PageHeader` — standard SaaS dashboard conventions. | New domain pages copy the existing master-detail pattern; don't invent a fresh page shape per feature. |
| **Aesthetic-Usability Effect** | `.section-card` (white card, muted header bar, consistent radius/border) and the `.detail-form-fields` CSS upgrade (34px/13px inputs) make forms feel considered without per-field overrides. | Heading hierarchy is currently inconsistent (`text-lg font-semibold`-style combos are rare in the codebase). Pick one scale — page title / section-card header / field label — and apply it as a shared class, not inline per component. |
| **Hick's Law** | `SearchableSelect` hides its option list until the user types instead of dumping 40 job types on screen. | Timesheet per-day settings are already collapsed by default in `timesheet-week-grid.tsx` — keep new per-day/advanced options (e.g. `custom_rules` overrides) behind that same collapsed-by-default pattern rather than always-visible fields. |
| **Fitts's Law** | Standard buttons are `h-9` / `h-10` (36–40px) — a comfortable target. | `icon-xs` (`size-6`, 24px) is below a comfortable tap target. Reserve it for dense, mouse-only contexts (inline table actions on desktop), never as the sole action on a mobile row, and keep `gap-x-2`+ spacing from neighboring icons so mis-taps don't chain into the wrong action. |
| **Law of Proximity** | `.section-card` + `space-y-1.5` groups related fields; `DetailFrame` groups related cards within a `DetailSlide`. | Group by domain meaning, not by form-row order — don't split a person's contact fields across two section-cards just because the form got long. |
| **Zeigarnik Effect** | None yet — auto-save is currently invisible. | Add a small save-state affordance to the desktop detail header and `MobileEntityDetailLayout` ("Saving…" → "Saved", fading after ~1.5s) off the same debounce hook. This is the single highest-value UX gap in the app right now. |
| **Goal-Gradient Effect** | `timesheet-estimate-panel.tsx` already shows projected pay before entries are finalized — a running total is itself a goal-gradient cue. | There's no multi-step flow anywhere (`AddTimesheetDialog` / `AddPersonDialog` are deliberately single-screen, plain-`useState` forms). Don't add a stepper just to use one — flat forms with instant/debounced save is the established convention here, not wizards. |
| **Law of Similarity** | Status badges are centralized (`status-badge.tsx`); `.list-row-selected` gives one selection treatment across every list type. | No shared `Switch`/toggle primitive exists yet — booleans go through `Checkbox` app-wide, which is consistent as-is. If a toggle-style switch is ever needed, add it once as `components/ui/switch.tsx` and use it everywhere, not just where it was first needed. |
| **Miller's Law** | The sidebar stays short (primary nav only; admin moved under `/settings`). | When a detail pane grows past ~7 fields, add another `DetailSlide` tab instead of a longer scroll — the slide system exists exactly for this. |
| **Doherty Threshold** | The 1000ms auto-save debounce is already tuned to feel instant — but per Zeigarnik above, the user currently can't *see* that it landed. | No loading skeletons exist anywhere yet (`Skeleton` / `animate-pulse` return zero matches in the codebase). Zustand stores fetch on mount into what's presumably a blank gap — add a lightweight skeleton or spinner to list views and the estimate panel instead of a flash of empty content. |

### On "why does this look like Untitled UI"

It's not literally the Untitled UI kit — the stack is shadcn/ui + Radix primitives on Tailwind 4 (see Architecture). Untitled UI, Tailwind UI, and shadcn's own defaults have converged on the same visual grammar — slate/neutral palette, soft `rounded-lg`/`rounded-xl` corners, 1px hairline borders, a muted card-header bar, restrained shadows — because they're solving the same "clean SaaS" brief on the same underlying Tailwind scale. That convergence is doing a lot of the "looks professional" work for free; the gaps in the table above (save-state feedback, loading states, typography consistency) are what's actually left to close, not the component kit itself.
