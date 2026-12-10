# Spark welcome log collector (read-only). Prints the WHOLE welcome session of the newest app run, from the very first line of that run.
# No chat text, no keys: only lines about the welcome animation, windows, graphics and crashes. Run by the delivery bat; output goes into the report.
$ErrorActionPreference = 'SilentlyContinue'
$dir = 'C:\spark-native-data\home\.spark\v2\logs'
$f = Get-ChildItem -LiteralPath $dir -Filter *.log -File | Sort-Object LastWriteTime | Select-Object -Last 1
if (-not $f) { 'no app log file found in ' + $dir; return }
'log file: ' + $f.FullName + '  modified ' + $f.LastWriteTime.ToString('s') + '  size ' + $f.Length
$lines = Get-Content -LiteralPath $f.FullName -Encoding UTF8
'total lines in that file: ' + $lines.Count
$last = $null
foreach ($l in $lines) { if ($l -match '\[pid:(\d+)\] \[main\] \[welcome-fx\]') { $last = $Matches[1] } }
if (-not $last) { 'no welcome-fx line in the newest log (the welcome did not start, or it is switched off)'; }
else {
  'main process of the newest welcome run: pid ' + $last
  $pat = 'welcome-fx|createWindow|private-update|dom-ready|ready-to-show|gpu|GPU|crash|process-gone|unresponsive|launch-controller|window-lifecycle|desktop-window'
  $n = 0
  foreach ($l in $lines) {
    if ($l.Contains('[pid:' + $last + ']') -and ($l -match $pat)) {
      $n++
      if ($n -le 1200) { if ($l.Length -gt 420) { $l.Substring(0, 420) } else { $l } }
    }
  }
  'welcome-related lines printed: ' + [Math]::Min($n, 1200) + ' of ' + $n
}
# v168: the whole start-up of that run (every line from its first line until 3 s after the welcome said the app finished loading), so the slow steps of the app's own start-up can be seen.
# Only names, timings and counts. Noisy repeating lines (the 2.5 s poll, task index warnings, welcome lines already printed above) are left out.
if ($last) {
  '--- START-UP TIMELINE of that run (all main and host lines until 3 s after the app finished loading; repeating noise left out) ---'
  $m = 0; $stop = $false; $endTs = $null
  foreach ($l in $lines) {
    if (-not $l.Contains('[pid:' + $last + ']')) { continue }
    if ($l -match '^\[(\d{4}-\d\d-\d\d \d\d:\d\d:\d\d\.\d+)\]') { $ts = [datetime]::ParseExact($Matches[1], 'yyyy-MM-dd HH:mm:ss.fff', $null) } else { $ts = $null }
    if ($l -match 'the app finished loading after') { $endTs = $ts }
    if ($endTs -and $ts -and (($ts - $endTs).TotalSeconds -gt 3)) { break }
    if ($l -match 'welcome-fx|listStagedAiComments|task-index-repo|cua-pip-session') { continue }
    $m++
    if ($m -le 700) { if ($l.Length -gt 300) { $l.Substring(0, 300) } else { $l } }
  }
  'start-up lines printed: ' + [Math]::Min($m, 700) + ' of ' + $m
}
'--- Windows events of the last 12 hours that point to a graphics stall or an app hang (read-only) ---'
try {
  $e = Get-WinEvent -FilterHashtable @{LogName='System'; StartTime=(Get-Date).AddHours(-12)} -ErrorAction Stop | Where-Object { $_.Id -eq 4101 -or $_.ProviderName -match 'Display|nvlddmkm|igfx|dxgkrnl' } | Select-Object -First 15
  if ($e) { foreach ($x in $e) { $x.TimeCreated.ToString('s') + ' ' + $x.ProviderName + ' id ' + $x.Id + ' ' + (($x.Message -split "`n")[0]) } } else { 'none found in the System log' }
} catch { 'could not read the System log' }
try {
  $h = Get-WinEvent -FilterHashtable @{LogName='Application'; Id=1002; StartTime=(Get-Date).AddHours(-12)} -ErrorAction Stop | Where-Object { $_.Message -match 'Spark' } | Select-Object -First 5
  if ($h) { foreach ($x in $h) { $x.TimeCreated.ToString('s') + ' app hang: ' + (($x.Message -split "`n")[0]) } } else { 'no Spark app hang events' }
} catch { 'could not read the Application log' }
'--- end of welcome session log ---'
