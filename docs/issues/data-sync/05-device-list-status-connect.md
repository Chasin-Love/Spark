# 05: Full Device List Status and Connection

Status: done

**Parent:** [Data sync: push local config to remote devices](../../remote/data-sync.md)

**What to build:** The data sync page's device list covers all syncable devices this machine knows. Unconnected devices show a gray dot, "not connected" and a "connect" button. Devices needing install, upgrade, identity confirmation or credentials also show as "not connected + connect". Clicking "connect" opens the connection wizard; during connection the device row shows "connecting..."; after a successful connection it returns to the data sync page with the button changed to "sync"; on failure it returns to "connect". When a device is online but its last sync failed or partially failed, it shows a red dot, "last sync failed" and an outline-styled "retry", clicking which opens the sync dia窗。没有任何设备时显示空状态和「连接远端设备」按钮，打开已有的连接向导。未安装的设备、所有连接配置都已退役的设备不出现。

**Blocked by:** [04: Tracer: data sync page and skill push](04-data-sync-page-skill-push.md)

## Acceptance criteria

- [x] The device row's status dot, copy and buttons strictly follow the spec's device status table: online success, online never synced, online sync failed, connecting, offline / connection failed / pending.
- [x] Pending (needs install / needs upgrade / identity to confirm / missing credentials) shows as a gray dot, "not connected" and "connect". Install, upgrade, identity confirmation and credential entry are handled by the connection wizard; the data sync page does nothing extra.
- [x] "Connect" opens the existing connection wizard and performs a device-level connection, without opening a project, creating a project, or adding a connection link.
- [x] The connection wizard's `returnTarget` gains `data-sync`. It is passed when opened from the data sync page; after a successful connection it returns to the data sync page, not the "remote devices" page.
- [x] Connection state comes only from the Source Server management snapshot, not stored separately in the page; cancelled or late connection results do not change the page.
- [x] "Last sync failed" comes only from ticket 04's device sync state; both `partial` and `failed` show as failed.
- [x] The empty state's "connect remote device" opens the connection wizard in device management mode, with `returnTarget` also `data-sync`; on success it returns to the data sync page with the new device in the list.
- [x] Device filter: only show devices whose `installState` is installed and which have at least one non-retired (`lifecycleState` not `retired`) Connection Profile; dev-only direct Server connections are not shown.
- [x] Transport and target address come from the Connection Profile; when a device has multiple Profiles, the selection rules of `getRemoteDevicePresentationInput` apply.
- [x] Chinese and English copy complete; every status dot is distinguishable in dark and light themes.
- [x] Tests before code changes.

## Verification

- Seam 2: inject different management snapshots and device sync states, asserting the 5 device rows, pending-device display, button availability, empty state and filter rules (not installed, all Profiles retired, dev-only direct connect); 'connect' and the empty-state button open the connection wizard with `returnTarget: 'data-sync'`.
- Seam 3 (local Docker remote runner): use the runner-provided offline / recover actions to take the device offline (the port stays the same after container restart); after recovery, click "connect" on the data sync page, finish connecting in the connection wizard, assert returning to the data sync page with the device row changed to "sync", and finally the dialog can open.
