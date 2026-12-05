@echo off
setlocal
title Spark native - empty profile C:\spark-native-data
rem B7c v5 launcher. APPDATA and LOCALAPPDATA are NOT redirected any more (USERPROFILE and HOME are, see below):
rem Electron and Windows need them for the GPU cache, crash handler and window state.
rem The empty profile is kept with the app's own variables only.
set "ROOT=C:\spark-native-data"
if not exist "%ROOT%\home" mkdir "%ROOT%\home"
if not exist "%ROOT%\userdata" mkdir "%ROOT%\userdata"
rem B7c v5: the user data (Ollama provider, tasks, settings) lives in %ROOT%\home\.spark, as in B7b where USERPROFILE and HOME pointed there.
rem Only USERPROFILE and HOME go back to that folder. APPDATA and LOCALAPPDATA stay the real Windows ones.
rem To turn the home redirect off, create an empty file %ROOT%\no-home-redirect.
if not exist "%ROOT%\no-home-redirect" set "USERPROFILE=%ROOT%\home"
if not exist "%ROOT%\no-home-redirect" set "HOME=%ROOT%\home"
echo Data check (found = file exists):
if exist "%ROOT%\home\.spark\v2\provider_config.json" (echo   provider_config.json in %ROOT%\home\.spark\v2 : found) else (echo   provider_config.json in %ROOT%\home\.spark\v2 : NOT found)
if exist "%ROOT%\home\.spark\v2\tasks-index.sqlite" (echo   tasks-index.sqlite in %ROOT%\home\.spark\v2 : found) else (echo   tasks-index.sqlite in %ROOT%\home\.spark\v2 : NOT found)
if exist "%ROOT%\appdata" echo   old redirected appdata folder exists: %ROOT%\appdata
set "NODE_OPTIONS="
set "SPARK_DATA_BASE_DIR=%ROOT%\home"
set "SPARK_DESKTOP_HOME_DIR=%ROOT%\home"
set "SPARK_DESKTOP_USER_DATA_DIR=%ROOT%\userdata"
set "SPARK_TELEMETRY_ENABLED="
set "SPARK_ALLOW_VENDOR_ENDPOINTS="
set "EXE=%~dp0Spark\Spark.exe"
echo Starting %EXE%
echo Profile: %ROOT%
if not exist "%EXE%" echo PROBLEM: exe is missing.
if not exist "%EXE%" goto END
echo Closing any running or hidden Spark Preview (up to 8 tries, so the single-instance lock is really free) ...
powershell -NoProfile -Command "for($i=0;$i -lt 8;$i++){ $r=Get-Process -Name 'Spark Preview' -ErrorAction SilentlyContinue; if(-not $r){ break }; Write-Host ('  found '+@($r).Count+' Spark Preview process(es), stopping them'); $r | Stop-Process -Force -ErrorAction SilentlyContinue; Start-Sleep -Seconds 2 }; if(Get-Process -Name 'Spark Preview' -ErrorAction SilentlyContinue){ Write-Host '  WARNING: a Spark Preview process is still alive, the new start may quit at once' } else { Write-Host '  no Spark Preview process is running now' }"
echo Launching and watching it for 25 seconds. Its own console output goes to %ROOT%\launch-stdout.txt and launch-stderr.txt ...
powershell -NoProfile -Command "$p=Start-Process -FilePath '%EXE%' -PassThru -RedirectStandardOutput '%ROOT%\launch-stdout.txt' -RedirectStandardError '%ROOT%\launch-stderr.txt'; $t=0; while($t -lt 25 -and -not $p.HasExited){ Start-Sleep -Seconds 1; $t++ }; if($p.HasExited){ Write-Host ('PROBLEM: Spark exited after '+$t+' s with exit code '+$p.ExitCode+'. Send launch-stdout.txt and launch-stderr.txt from %ROOT% and the newest .log in %ROOT%\home\.spark\v2\logs.') } else { Write-Host ('Spark is running (pid '+$p.Id+') after '+$t+' s. Look for Spark Preview on the taskbar or in the tray.') }"
:END
echo.
pause
endlocal
