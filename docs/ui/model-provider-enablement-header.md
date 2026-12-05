# Model Provider Enablement Header

On the model provider detail page, the enabled state and the enable/disable action are shown on the same title row.

- The status badge appears after the provider name.
- The "Enable / Disable" button follows the status badge, avoiding mixing with the secondary actions on the right.
- The right action area keeps only non-enable actions such as view usage and delete.

Related implementation:

- `packages/ui/src/settings/model-provider-section/ProviderCardSections.tsx`
- `packages/ui/test/modelProviderEnablementHeader.test.ts`
