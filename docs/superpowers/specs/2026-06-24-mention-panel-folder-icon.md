# Mention Panel Folder Entries

## Background

`@` file candidates can now return folders, but the candidate preview layer used to render only files, so directories still show as plain file icons, inconsistent with the mention token semantics in the input.

## Goal

- When an `@` file candidate's data carries `kind: "directory"`, both the candidate preview and the mention token show a folder icon.
- Plain files keep the existing file icon resolution.
- File search, filtering, insertion and the serialization format are unchanged.

## Boundary

- Only the UI display layer changes; the protocol and file scanning logic are untouched.
- Directory icon semantics come through the structured `kind`, never guessed from path suffixes.
- Desktop and Web mention interaction is unaffected.

## Acceptance

- Directory candidates in the `@` panel show a folder icon.
- Directory mention tokens in the input still show a folder icon.
- File candidate icon behavior is unchanged.