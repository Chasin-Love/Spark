/* spark-grab.exe : silent screen / window picture for the Spark welcome animation.
   GUI subsystem: no console, no window, no capture border (plain GDI, not the Windows Graphics Capture API).
   Usage:  spark-grab.exe                  -> primary screen as 24-bit BMP on stdout, full physical resolution
           spark-grab.exe window <HWND>    -> that window's own composited picture (PrintWindow, full content) as BMP on stdout
   spark-grab.exe zorder <HWND>    -> one text line: visible, cloaked, layered, windows above it, what is at the screen centre
   spark-grab.exe trace <ms>       -> text lines of how the screen changes over time (25 points, about every 5 ms)
   Exit code 0 = a whole BMP was written; anything else = failed, nothing useful on stdout. */
#include <windows.h>
#include <dwmapi.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

static int write_all(HANDLE h, const void *p, DWORD n) {
  const char *c = (const char *)p;
  while (n) { DWORD w = 0; if (!WriteFile(h, c, n, &w, NULL) || w == 0) return 0; c += w; n -= w; }
  return 1;
}

static int emit_bmp(HDC srcdc, HBITMAP hbm, int w, int h) {
  BITMAPINFOHEADER bi; memset(&bi, 0, sizeof bi);
  bi.biSize = sizeof bi; bi.biWidth = w; bi.biHeight = h; bi.biPlanes = 1; bi.biBitCount = 24; bi.biCompression = BI_RGB;
  DWORD stride = ((DWORD)w * 3 + 3) & ~3u;
  DWORD size = stride * (DWORD)h;
  unsigned char *buf = (unsigned char *)malloc(size);
  if (!buf) return 0;
  if (GetDIBits(srcdc, hbm, 0, (UINT)h, buf, (BITMAPINFO *)&bi, DIB_RGB_COLORS) != h) { free(buf); return 0; }
  BITMAPFILEHEADER fh; memset(&fh, 0, sizeof fh);
  fh.bfType = 0x4D42; fh.bfOffBits = sizeof fh + sizeof bi; fh.bfSize = fh.bfOffBits + size;
  HANDLE out = GetStdHandle(STD_OUTPUT_HANDLE);
  if (out == NULL || out == INVALID_HANDLE_VALUE) { free(buf); return 0; }
  int ok = write_all(out, &fh, sizeof fh) && write_all(out, &bi, sizeof bi) && write_all(out, buf, size);
  free(buf);
  return ok;
}


/* zorder mode: one text line about a window, to answer "is it really on top and shown?" (no titles, no content). */
static HWND g_target; static int g_above; static int g_found;
static BOOL CALLBACK enum_cb(HWND h, LPARAM lp) {
  (void)lp;
  if (h == g_target) { g_found = 1; return FALSE; }
  if (!IsWindowVisible(h) || IsIconic(h)) return TRUE;
  DWORD cl = 0; DwmGetWindowAttribute(h, 14 /* DWMWA_CLOAKED */, &cl, sizeof cl);
  if (cl) return TRUE;
  RECT r; if (!GetWindowRect(h, &r)) return TRUE;
  if (r.right - r.left < 100 || r.bottom - r.top < 100) return TRUE;
  g_above++;
  return TRUE;
}
static int zorder_line(HWND hw) {
  if (!IsWindow(hw)) return 2;
  RECT r; GetWindowRect(hw, &r);
  DWORD cloaked = 0; DwmGetWindowAttribute(hw, 14, &cloaked, sizeof cloaked);
  LONG ex = GetWindowLongA(hw, GWL_EXSTYLE);
  g_target = hw; g_above = 0; g_found = 0; EnumWindows(enum_cb, 0);
  POINT c = { GetSystemMetrics(SM_CXSCREEN) / 2, GetSystemMetrics(SM_CYSCREEN) / 2 };
  HWND top = WindowFromPoint(c); HWND root = top ? GetAncestor(top, GA_ROOT) : NULL;
  HWND fg = GetForegroundWindow();
  char cls[64] = "?"; if (root) GetClassNameA(root, cls, sizeof cls);
  char fgc[64] = "?"; if (fg) GetClassNameA(fg, fgc, sizeof fgc);
  char line[512];
  int n = _snprintf(line, sizeof line,
    "visible=%d iconic=%d cloaked=%lu layered=%d topmost=%d windowsAbove=%d%s centreIsThis=%d centreClass=%s foregroundIsThis=%d foregroundClass=%s rect=%ld,%ld,%ld,%ld\n",
    IsWindowVisible(hw) ? 1 : 0, IsIconic(hw) ? 1 : 0, (unsigned long)cloaked, (ex & WS_EX_LAYERED) ? 1 : 0, (ex & WS_EX_TOPMOST) ? 1 : 0,
    g_above, g_found ? "" : "(not found)", root == hw ? 1 : 0, cls, fg == hw ? 1 : 0, fgc, r.left, r.top, r.right, r.bottom);
  HANDLE out = GetStdHandle(STD_OUTPUT_HANDLE);
  if (out == NULL || out == INVALID_HANDLE_VALUE || n <= 0) return 6;
  return write_all(out, line, (DWORD)n) ? 0 : 7;
}

/* trace mode: sample 25 screen points about every 5 ms for <ms> milliseconds and print a line only when the screen changes,
   when this loop itself was stalled for more than 40 ms, or every 250 ms. t is milliseconds since this program started. */
static int trace_run(int total) {
  HDC sdc = GetDC(NULL); if (!sdc) return 4;
  int w = GetSystemMetrics(SM_CXSCREEN), h = GetSystemMetrics(SM_CYSCREEN);
  LARGE_INTEGER fq, t0, now; QueryPerformanceFrequency(&fq); QueryPerformanceCounter(&t0);
  int prev[25]; int havePrev = 0; long lastPrint = -1000, lastT = 0; int lines = 0;
  char *buf = (char *)malloc(60000); if (!buf) return 4; int len = 0;
  for (;;) {
    QueryPerformanceCounter(&now);
    long t = (long)((now.QuadPart - t0.QuadPart) * 1000 / fq.QuadPart);
    if (t > total) break;
    int cur[25], sum = 0, i, j;
    for (j = 0; j < 5; j++) for (i = 0; i < 5; i++) {
      COLORREF c = GetPixel(sdc, w * (i * 2 + 1) / 10, h * (j * 2 + 1) / 10);
      int v = (GetRValue(c) + GetGValue(c) + GetBValue(c)) / 3; cur[j * 5 + i] = v; sum += v;
    }
    int chg = 0; if (havePrev) for (i = 0; i < 25; i++) chg += abs(cur[i] - prev[i]);
    long gap = t - lastT;
    if ((chg >= 6 || gap > 40 || t - lastPrint >= 250 || !havePrev) && lines < 700 && len < 59000) {
      len += _snprintf(buf + len, 60000 - len, "t=%ld mean=%d chg=%d gap=%ld\n", t, sum / 25, chg, gap); lines++; lastPrint = t;
    }
    memcpy(prev, cur, sizeof prev); havePrev = 1; lastT = t;
    Sleep(5);
  }
  ReleaseDC(NULL, sdc);
  HANDLE out = GetStdHandle(STD_OUTPUT_HANDLE);
  int ok = (out != NULL && out != INVALID_HANDLE_VALUE) && write_all(out, buf, (DWORD)len);
  free(buf);
  return ok ? 0 : 7;
}

int WINAPI WinMain(HINSTANCE a, HINSTANCE b, LPSTR cmd, int show) {
  (void)a; (void)b; (void)show;
  typedef BOOL (WINAPI *SetCtx)(HANDLE);
  HMODULE u = GetModuleHandleA("user32.dll");
  SetCtx f = u ? (SetCtx)GetProcAddress(u, "SetProcessDpiAwarenessContext") : NULL;
  if (f) f((HANDLE)-4); /* per-monitor v2 */ else SetProcessDPIAware();

  if (cmd && *cmd == '"') { /* tolerate a command line that arrives wrapped in quotes */ static char cb[128]; size_t n = strlen(cmd + 1); if (n > 120) n = 120; memcpy(cb, cmd + 1, n); cb[n] = 0; if (n && cb[n - 1] == '"') cb[n - 1] = 0; cmd = cb; }
  if (cmd && strncmp(cmd, "trace ", 6) == 0) { int ms = atoi(cmd + 6); if (ms < 100) ms = 100; if (ms > 6000) ms = 6000; return trace_run(ms); }
  if (cmd && strncmp(cmd, "zorder ", 7) == 0) return zorder_line((HWND)(ULONG_PTR)_strtoui64(cmd + 7, NULL, 10));
  int windowMode = (cmd && strncmp(cmd, "window ", 7) == 0);
  if (windowMode) {
    HWND hw = (HWND)(ULONG_PTR)_strtoui64(cmd + 7, NULL, 10);
    RECT r;
    if (!IsWindow(hw) || !GetWindowRect(hw, &r)) return 2;
    int w = r.right - r.left, h = r.bottom - r.top;
    if (w < 16 || h < 16 || w > 8192 || h > 8192) return 3;
    HDC sdc = GetDC(NULL); HDC mdc = CreateCompatibleDC(sdc); HBITMAP hbm = CreateCompatibleBitmap(sdc, w, h);
    if (!sdc || !mdc || !hbm) return 4;
    HGDIOBJ old = SelectObject(mdc, hbm);
    BOOL pw = PrintWindow(hw, mdc, 2 /* PW_RENDERFULLCONTENT */);
    SelectObject(mdc, old);
    int ok = pw && emit_bmp(mdc, hbm, w, h);
    DeleteObject(hbm); DeleteDC(mdc); ReleaseDC(NULL, sdc);
    return ok ? 0 : 5;
  }

  int w = GetSystemMetrics(SM_CXSCREEN), h = GetSystemMetrics(SM_CYSCREEN);
  if (w < 16 || h < 16 || w > 8192 || h > 8192) return 3;
  HDC sdc = GetDC(NULL);
  HDC mdc = CreateCompatibleDC(sdc);
  HBITMAP hbm = CreateCompatibleBitmap(sdc, w, h);
  if (!sdc || !mdc || !hbm) return 4;
  HGDIOBJ old = SelectObject(mdc, hbm);
  BOOL ok1 = BitBlt(mdc, 0, 0, w, h, sdc, 0, 0, SRCCOPY); /* no CAPTUREBLT: it makes layered windows and the cursor flicker */
  SelectObject(mdc, old);
  int ok = ok1 && emit_bmp(mdc, hbm, w, h);
  DeleteObject(hbm); DeleteDC(mdc); ReleaseDC(NULL, sdc);
  return ok ? 0 : 5;
}
