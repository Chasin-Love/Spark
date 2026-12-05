# Web platform adaptation

\`createWebPlatform\` is the IPlatformService implementation shared by plain Web and phone remote control. The platform proxy still only routes originally permitted operations; file saves always happen in the current browser, never handing remote file paths to the desktop downloader.

- \`saveFile\` accepts a raw ArrayBuffer or URL read result, at most 50 MiB, allowing empty files.
- URL content is read as a stream with actual byte count checked; errors stop the read. Only HTTP, HTTPS, data, and blob sources are accepted.
- Download filenames are cleaned of paths and illegal characters; after triggering, the temporary link is removed and the Blob URL revoked.
- success only means handed to the browser for download, not that the user confirmed or the file landed on disk. A canceled download cannot be reliably observed by the page.
- This module holds no workspace, task, session, or stream state; existing remote-control connection, event, and owner semantics are unchanged.
