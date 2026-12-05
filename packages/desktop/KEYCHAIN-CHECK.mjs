// Spark item 4: Windows keychain (DPAPI/Credential Manager) round trip with a synthetic value.
import { AsyncEntry } from "@napi-rs/keyring";
const e = new AsyncEntry("spark-keychain-check", "synthetic");
const v = "SYNTHETIC_" + Date.now();
await e.setPassword(v);
const back = await e.getPassword();
console.log(back === v ? "KEYCHAIN GREEN: write and read matched" : "KEYCHAIN RED: mismatch");
await e.deletePassword();
console.log((await e.getPassword()) == null ? "KEYCHAIN GREEN: cleanup done" : "KEYCHAIN RED: value still there");
