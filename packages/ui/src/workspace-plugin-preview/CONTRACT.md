# Workspace plugin preview

Owns the workspace entry's plugin thumbnails and selection list; data comes through the existing catalog hook, with no second copy of plugin install state.

Only enabled, conflict-free plugins can be referenced. Selection outputs the canonical plugin mention; browsing the marketplace follows existing navigation events. workspace/session isolation, sorting, and loading states keep the original logic.

Thumbnails and lists reuse PluginIcon's image size rules, not overriding img sizing; the placeholder icon for a missing image stays 16px. Shared images show fully at original aspect, with corners clipped by the container.
