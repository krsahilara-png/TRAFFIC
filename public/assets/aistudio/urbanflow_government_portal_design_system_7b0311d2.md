---
name: "UrbanFlow Government Portal"
description: "A hybrid dark-and-light enterprise smart-city government traffic portal design system combining operational dark workspaces with calm light analytical and governance views."
---

## Overview

UrbanFlow Government Portal is a hybrid enterprise design system built for municipal traffic officers, city planners, and smart-city administrators in Bhopal. Operational command, live map, camera inference, signal intelligence, corridor coordination, emergency routing, digital twin, simulation, and command shell views use a focused **Dark Operational Theme** (`#101827` background, `#182438` surface, `#202F45` elevated surface, `#1677FF` primary accent, `#13B8A6` secondary accent). Analytical, intersection, route planning, executive reporting, pilot governance, city registry, and settings views use the **Light Civic Theme** (`#FAF9FB` canvas, `#FFFFFF` cards, `#001428` Government Navy, `#974800` Civic Amber). Both themes share identical spacing, typography, radii, navigation structure, and Shadow Mode safety notices.

## Colors

The hybrid palette pairs authoritative **Government Navy** (`#0F2942` / `#001428`) and **Civic Amber** (`#974800`) on light surfaces with a high-legibility **Operational Slate** dark palette (`#101827` background, `#182438` surface, `#202F45` elevated surface, `#1677FF` primary accent, `#13B8A6` teal secondary accent) on dark workspaces.

- **Primary:** Government Navy (`#001428`) in light mode; Operational Blue (`#1677FF`) in dark mode.
- **Secondary:** Civic Amber (`#974800`) for advisory notices in light mode; Operational Teal (`#13B8A6`) for secondary accents in dark mode.
- **Status Colors:** Semantic green, amber, and red used strictly for traffic flow, wait-time severity, data provenance, and system health—never decoratively.

```yaml
colors:
  success: "#15803D"
  on-success: "#FFFFFF"
  success-container: "#DCFCE7"
  on-success-container: "#14532D"
  warning: "#B45309"
  on-warning: "#FFFFFF"
  warning-container: "#FEF3C7"
  on-warning-container: "#78350F"
  light:
    primary: "#001428"
    on-primary: "#FFFFFF"
    primary-container: "#0F2942"
    on-primary-container: "#E9F1FF"
    secondary: "#974800"
    on-secondary: "#FFFFFF"
    secondary-container: "#FFEDE4"
    on-secondary-container: "#652E00"
    error: "#BA1A1A"
    on-error: "#FFFFFF"
    error-container: "#FFDAD6"
    on-error-container: "#93000A"
    background: "#FAF9FB"
    on-background: "#1B1C1E"
    surface: "#FAF9FB"
    surface-container-lowest: "#FFFFFF"
    surface-container-low: "#F5F3F5"
    surface-container: "#EFEDF0"
    surface-container-high: "#E9E8EA"
    surface-container-highest: "#E3E2E4"
    on-surface: "#1B1C1E"
    surface-variant: "#E0E2EA"
    on-surface-variant: "#43474D"
    outline: "#74777E"
    outline-variant: "#C3C6CE"
  dark:
    primary: "#1677FF"
    on-primary: "#131313"
    primary-container: "#1D4ED8"
    on-primary-container: "#DBEAFE"
    secondary: "#13B8A6"
    on-secondary: "#042F2E"
    secondary-container: "#11423E"
    on-secondary-container: "#99F6E4"
    error: "#F87171"
    on-error: "#450A0A"
    error-container: "#7F1D1D"
    on-error-container: "#FECACA"
    background: "#101827"
    on-background: "#F8FAFC"
    surface: "#101827"
    surface-container-lowest: "#182438"
    surface-container-low: "#182438"
    surface-container: "#182438"
    surface-container-high: "#202F45"
    surface-container-highest: "#202F45"
    on-surface: "#F8FAFC"
    surface-variant: "#202F45"
    on-surface-variant: "#A7B4C8"
    outline: "#3B4D6B"
    outline-variant: "#2A3B55"
```

## Typography

**Red Hat Text** provides clear, geometric authority for page titles, card headings, and metric figures. **Instrument Sans** handles all body copy, navigation items, and form controls for high legibility at compact sizes. **Red Hat Mono** is reserved for tabular timestamps, coordinates, and vehicle counts.

```yaml
typography:
  display-lg:
    fontFamily: "Red Hat Text"
    fontSize: 36px
    fontWeight: 700
    lineHeight: 44px
    letterSpacing: -0.5px
  display-lg-mobile:
    fontFamily: "Red Hat Text"
    fontSize: 28px
    fontWeight: 700
    lineHeight: 36px
    letterSpacing: -0.25px
  headline-lg:
    fontFamily: "Red Hat Text"
    fontSize: 24px
    fontWeight: 700
    lineHeight: 32px
    letterSpacing: -0.2px
  headline-md:
    fontFamily: "Red Hat Text"
    fontSize: 18px
    fontWeight: 600
    lineHeight: 26px
    letterSpacing: -0.1px
  title-md:
    fontFamily: "Red Hat Text"
    fontSize: 15px
    fontWeight: 600
    lineHeight: 22px
    letterSpacing: 0px
  body-md:
    fontFamily: "Instrument Sans"
    fontSize: 14px
    fontWeight: 400
    lineHeight: 21px
    letterSpacing: 0px
  body-sm:
    fontFamily: "Instrument Sans"
    fontSize: 13px
    fontWeight: 400
    lineHeight: 19px
    letterSpacing: 0px
  label-lg:
    fontFamily: "Instrument Sans"
    fontSize: 13px
    fontWeight: 600
    lineHeight: 18px
    letterSpacing: 0.1px
  label-sm:
    fontFamily: "Instrument Sans"
    fontSize: 12px
    fontWeight: 600
    lineHeight: 16px
    letterSpacing: 0.4px
  mono-sm:
    fontFamily: "Red Hat Mono"
    fontSize: 12px
    fontWeight: 500
    lineHeight: 16px
    letterSpacing: 0px
```

## Layout & Spacing

The dashboard uses a **12-column Fluid Grid** inside a 1440px max-width workspace beside a 256px persistent left navigation sidebar on desktop. An 8px base spacing unit (with a 4px micro-step) governs all gutters, card padding, and section gaps.

```yaml
spacing:
  gutter-xs: 4px
  gutter-sm: 8px
  gutter-md: 16px
  gutter-lg: 24px
  gutter-xl: 32px
  section: 24px
  page-margin: 24px
```

## Elevation & Depth

Hierarchy relies on **tonal surface contrast** (`#FAF9FB` background against `#FFFFFF` cards) paired with crisp `1px` `outline-variant` borders (`#C3C6CE`) and minimal ambient shadow (`0 1px 2px rgba(0, 20, 40, 0.04)`). Avoid heavy drop shadows, glassmorphism, or dark-mode neon glows.

## Shapes

Corners are structured and civic—neither overly pill-shaped nor harsh—using `8px` for cards and inputs, `6px` for buttons and badges, and `9999px` only for status indicator dots and compact status pills.

```yaml
rounded:
  sm: 4px
  DEFAULT: 6px
  md: 8px
  lg: 12px
  full: 9999px
```

## Motion & Micro-interaction

Transitions are crisp, immediate, and restrained. Interactive controls respond in `120ms` with `ease-out` color and border shifts; nothing pulses decoratively or animates layout geometry.

```yaml
motion:
  state-change:
    duration: 120ms
    delay: 0ms
    timingFunction: ease-out
  surface-enter:
    duration: 200ms
    delay: 0ms
    timingFunction: cubic-bezier(0.2, 0, 0, 1)
```

## Voice & Content Strategy

- **Tone of voice:** Clear, plain-spoken, and official—written so any municipal traffic officer can act without reading a manual. Avoid developer jargon (`Tick #`, `WebSocket`, `14J / 20S`, `DRL`, `Shadow Mode` without explanation).
- **Capitalisation:** Title Case for navigation items and page titles; Sentence case for descriptions, banners, and table notes.
- **Terminology:** Use "Junction" (not "Node"), "Wait Time" (not "Avg Delay Sec"), "Advisory Mode" (with plain explanation that roadside signals are not controlled), and "Busy Junctions" (not "Spillback Intersections").
- **Button and action labels:** Action-first verb phrases (`Pause Simulation`, `Open Full Map`, `Check Cameras`, `View All 14 Junctions`).
- **Numbers and units:** Always use `tabular-nums` with explicit units (`34 km/h`, `24 sec`, `3 of 14`).

## Components

Component implementations live as individual HTML sticker sheet files in
`components/`. Each file contains the canonical, styled HTML components with
`<!-- COMPONENT: name -->` comment markers. Read each file before use.

- **Badge** → `@components/badge.html` — `badge-numeric`, `badge-dot`
- **Button** → `@components/button.html` — `button-primary`, `button-icon`, `button-with-icon`
- **Card** → `@components/card.html` — `card-elevated`, `card-action`, `card-interactive`, `card-interactive-2`
- **Typography** → `@components/typography.html` — `typography-display`, `typography-body`, `typography-label`
