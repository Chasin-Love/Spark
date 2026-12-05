# Model Switch Toast

## Display contract

- After an existing session finishes a model switch, show the default top-centered Toast.
- Chinese copy: `已从 {fromModel} 切换至 {toModel}`.
- English copy: `Switched from {fromModel} to {toModel}`.
- `fromModel` and `toModel` follow the existing provider/model label formatting rules.
- The Toast only reports the switch result, with no added performance-impact notes; the existing suppression rules such as reselecting the same model in a draft stay unchanged.
