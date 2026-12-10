# Message body link context menu

The context menu for HTTP/HTTPS links in the message stream shows in this order:

| Group | Chinese         | English         | Icon and behavior                           |
| ---- | --------------- | --------------- | ------------------------------------------- |
| 打开 | 在 Spark 中打开 | Open in Spark   | `PanelRight`；调用现有强制内置浏览器入口    |
| 打开 | 在浏览器中打开  | Open in browser | `ExternalLink`；调用现有强制外部浏览器入口  |
| 复制 | 复制链接        | Copy link       | `Copy`；将原始完整 URL 写入当前客户端剪贴板 |

The two open options sit adjacent, with one separator shown only before "Copy link". The menu reuses the shared
ContextMenu styling, keeping light/dark themes, keyboard operation and narrow-screen positioning. Both Chinese and English display in full.
What gets copied is the URL, including query parameters and fragment, not the link display text; copying does not open the page.
When the clipboard is unavailable or the write fails, a UI warning is logged and no unhandled Promise rejection occurs.

```text
Right-click link → same menu
             ├─ Open in Spark (在 Spark 中打开) → existing onOpenExternalUrl
             ├─ Open in browser (在浏览器中打开) → existing platform.openExternal
             └─ Copy link (复制链接) → current client navigator.clipboard
```

Target selection for plain clicks and Ctrl/Cmd clicks keeps the existing rules. Web consumers without a Desktop PlatformProvider
keep their existing open callbacks; copying does not require the Desktop provider and does not call the remote clipboard.
This change only adjusts the body link menu, not the preview card or file link menus.

Acceptance: MLC01 covers real message stream right-click, copy/icon/grouping, both open targets and full URL copying;
component tests add no-Desktop-provider, copy failure and both languages; visual checks use Zai Light /
Zai Dark and wide/narrow layouts. Physical phone and Windows/Linux real-machine evidence is recorded separately.
