# Spark N7 (whole tree, one double-click)

Folder: put APPLY-SPARK-N7.bat and all Spark-N7.partNN files in ONE folder, then double-click the bat.
It installs to a NEW folder C:\spark-n7 and a native app in C:\spark-native. It never touches C:\ssrc, C:\spark-n6, C:\spark-clean or your data folders.
Time: install 5 to 40 minutes (pnpm reuses what N6 downloaded), type check 10 to 30 minutes, native build 15 to 40 minutes. Disk: about 3 GB for the tree plus about 2 GB for the native build.

## What you send me at the end (only these)
- Desktop\Spark-N7-report-1-dev.txt and Desktop\Spark-N7-report-2-native.txt (no keys, no chat text; read them first if you like)
- One screenshot of the taskbar with the DEV Spark open (main window fully loaded, not the loader)
- One screenshot of the taskbar with the NATIVE Spark open

## ASKED / IN PACKAGE / WHERE TO SEE / SEEN
| # | You asked | In this package | Where you see it | SEEN |
|---|-----------|-----------------|------------------|------|
| 1 | Taskbar shows the Spark logo | New dev app id (old cached atom cannot match) + the exe icon from N6 | Taskbar while dev Spark is open | NO |
| 2 | Type check green | Two missing settings ids registered (the N6 bug) | Step 9 prints GREEN | NO |
| 3 | Native app, no old chats or settings | Packaged Spark.exe in C:\spark-native with an empty profile in C:\spark-native-data | Native window opens empty; report 2 section 8 | NO |
| 4 | No scary vendor FAIL lines | Vendor-off requests are logged as "skipped (vendor off)" (several places) | Dev log / console lines | NO |
| 5 | Old chats rows with old format | Rows with incomplete meta_json use their own columns; nothing deleted or edited; logged once | Report 1 section 3, fewer warnings | NO |
| 6 | Report without extra work | Reports go to the tree folder and your Desktop; type-check errors are inside | Desktop | NO |
| 7 | Auto-hide sidebar row, build label (N6) | Unchanged, plus both rows now appear in Settings search | Settings | NO |

## Honest status
Everything here was built and tested in my sandbox only (626 tests green, scoped type checks clean). NOT tested on Windows: the bat from Step 12 on, the native build, the native launch, the taskbar icon, the isolation. All "SEEN" stay NO until your screenshots.
The native app is the normal unpacked Spark folder, not an installer: no registry, no Start menu entry. Delete C:\spark-native and C:\spark-native-data to remove it.
The self-updating private server is NOT in this package. Update = run the next package bat.
Windows Credential Manager: Spark stores keys under a name made from the data folder path, so the native app (different folder) does not see your old keys.
Undo: delete C:\spark-n7, C:\spark-native, C:\spark-native-data. Nothing else changed.
