# WSL Remote Workspace Realtime Boundary Fix

> **Status: historical incident record; the boundary conclusion still holds.** The `sendPrompt`/dynamic stream in this doc are the old entry points at the time of the fix;
> the current conversation main path has moved to V4 command/topic, but a plain WSL/server desktop connection must still never register
> the `relay_bridge` used by phone replayable.

## Background

A plain WSL remote workspace on desktop should keep going through the `desktop-continuous` main path.
The phone remote-control replayable attach path, and the relay behavior of the existing SSH / Docker / Bot remote runtimes, stay unchanged for now to avoid widening the regression surface.

## Problem

Current user reports concentrate on plain WSL remote workspaces.
The main process used to register this desktop path as a `relay_bridge` too.

That caused:

1. The remote host additionally subscribed to the remote `onDynamicStreamEvent` on `sendPrompt`
2. Every stream event was mirrored into `task_stream_mirror_batch`
3. The desktop host itself never needed to consume that replayable mirror, but the host bridge still deduped by `eventId`
   and held the cache
4. Under WSL the traffic is higher, and within a short time it bloated host memory; Windows/WSL swap and VHDX
   also grew rapidly alongside, appearing as "memory leak + disk usage explosion"

## This fix's boundaries

- Plain desktop WSL Remote Host: never register `relay_bridge`
- SSH / Docker plain remote workspace: keep the existing `relay_bridge` behavior unchanged
- Bot remote runtime / phone replayable attach path: keep using `relay_bridge`
- The host-side realtime bridge's `eventId` dedupe cache gets a fixed cap as a general defense, so an abnormal path never again grows memory linearly

## Verification points

- Opening a plain WSL workspace on desktop no longer creates a `relay_bridge` host
- An SSH remote workspace still keeps the original `relay_bridge` registration
- Bot remote runtime still keeps `relay_bridge`, leaving phone remote control and the bot path unaffected
- The host bridge allows an old `eventId` to be accepted again after the dedupe window, while resident memory stays bounded
