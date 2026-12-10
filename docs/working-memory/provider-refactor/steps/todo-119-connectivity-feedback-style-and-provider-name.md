# Todo119: Restore the green success feedback for connection tests, using the provider display name

> Status: implemented 2026-09-11, partial review done, unit tests and shared-browser verification passed; the full batch's final acceptance and push are still pending, with no real-phone shared-host / Pro joint test done.

## Confirmed root causes

- The success banner once used green text, a light green background and a green border. `31231492a8` changed the shared Provider feedback success style to neutral colors, keeping only the green check icon; the later `aa0d7970cd` added the close × without changing colors. The two changes must not be conflated into one cause.
- The connection test in `ProviderFormControls.tsx` directly passed `provider: providerId` in the in-progress, success, returned-failure and exception branches, never using the provider display name; that is not a normal fallback after a missing name.

## Ruled changes

1. Connection test success restores the green feedback: green text, light green background, green border, reusing the project semantic colors. Keep the close ×, the existing auto-dismiss duration and the re-test ability. The failure and in-progress states are not redesigned on this occasion.
2. All connection test messages uniformly use the existing provider display name resolution: name first, falling back to the Provider ID only when truly missing. Reuse `getProviderFormLabel` and the current View, never building a separate name table per account type; re-testing after a rename must show the new name.
3. The display name is only used for copy. Request parameters, the feedback dedupe key, model locating, config saving and log identity keep using the Provider ID; the model ID stays as-is.
4. Reuse the shared feedback component, never copying a separate banner. That component also carries save, delete and other feedback, and this item must not inadvertently change those actions' existing styles; if the success presentation needs to differ, use a minimal explicit display input, never guessing the business type from copy or the dedupe key.
5. Do not change the test Prompt, signing, auth, model resolution, Provider draft submission or request execution logic. Other unconfirmed banner issues are out of scope.

```text
Click connection test
  ├─ Provider ID / Model ID → original test request and feedback locating
  └─ Provider display name  → in-progress / success / failure messages
                                  └─ success: green feedback + close ×
```

## Acceptance and re-review

- [ ] Add tests first: the success banner's semantic color, check icon and close button all present; failure / in-progress feedback and the auto-dismiss and close behavior stay normal.
- [ ] Custom name, account provider name, missing-name fallback and re-test after rename all behave correctly; cover the success, returned-failure and exception branches, with requests still carrying the original ID.
- [ ] Update the shared interaction E2E, covering desktop and mobile Web, Chinese and English, light and dark themes, long-name wrapping and a clickable close button; do not expand into a full-product regression.
- [ ] Confirm the save, delete and other shared banners were not collaterally recolored; the timing of saving config before a connection test is unchanged.
- [ ] Batch-run the related tests, typecheck, lint and architecture checks; after a full review of this Todo, record the verification evidence and untested limits before marking it done.

## Implementation and review

- The name is passed down card → model list → test row through getProviderFormLabel; the four result messages use that name, while the dedupe key and model request parameters remain the original ID. The existing missing-name fallback is unchanged.
- The shared feedback only adds the successEmphasis display input, turned on explicitly for connection test success; save/delete stay in the neutral style. Close and the timer were not rewritten.
- Five tests failed first (red); combined with Todo124, Hook and service tests, 74 passed, covering success, returned errors, thrown exceptions, re-test after the name flows through, empty-name fallback and the actual request identity. The existing neutral-style save assertion still passes.
- 4 browser verifications passed (shared account / manual card, 390 Chinese light and 1200 English dark), verifying the green classes and the actual non-transparent background, the name, the close action and delete retry. Real phone/Pro was not tested; full-end acceptance is not claimed.
- Root typecheck, lint (0 errors / 41 warnings) and architecture 0 violations passed. The item-by-item review found no test Prompt/auth/signing/draft-timing changes; the final batch continues with the delivery re-review.
