# Tool search trace comparison

Registers the offline `toolSearchComparisonMessages`, introducing no runtime module dependency or state.

- Only in the comparison view, filters the structured search announcements, the references tied to search results, and the hints right after a successful result.
- Recognizes both ToolSearch and LocalToolSearch; ordinary body text, other tool results and call pairing must be kept.
- Does not modify the incoming messages; trace output keeps using the original request, and the comparison view must not be used as replay or persisted content.
