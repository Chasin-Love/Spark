# Queued Prompt Panel Blur Style

## Background

The queue panel sits above the composer and overlaps the input box through `-mb-7 pb-7`. The old style used `shadow-xl/5` for layering, but in the dark theme it made the queue panel and input box look like two separate cards.

## Goals

- The queue panel no longer uses shadow for layering.
- The queue panel keeps `rounded-t-2xl` and the existing overlap; the v4 migration reuses the old repo queue panel's `bg-surface backdrop-blur-md`, giving the panel background a blurred layer without depending on shadow.
- Do not modify the composer, permission, elicitation, quota, error banner or other bottom panels.

## Compatibility constraints

- Desktop and mobile Web use the same queue panel style.
- Dark/light themes keep using semantic surface tokens; no new hardcoded colors.
- Do not change queued prompt ordering, send-now, edit or delete logic.
