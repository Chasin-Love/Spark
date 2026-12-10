# mobile-ui

Reuses the login and remote-device screens' branding, platform icons, and bottom selection sheet.

Package subpaths stay stable. Components depend only on props and the existing theme; they request no services and hold no device identity or auth. BottomSheet follows Radix's accessible name, focus containment, and close semantics, with the caller owning open.

Full semantics: [Relay V2 spec](../../../../../docs/web-remote-control/relay-v2-pairing.md).
