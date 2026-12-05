@echo off
setlocal
title Spark - start with a EMPTY profile (your real chats and settings are not touched)
rem Starts Spark from this folder with its own empty home and Electron profile, so you can
rem compare new defaults against your saved ones. Nothing is deleted. To go back, start Spark normally.
rem NOT yet proven on Windows: it changes USERPROFILE for this one window only.
set "HERE=%~dp0"
set "PROFILE=C:\spark-clean-profile"
if not exist "%PROFILE%" mkdir "%PROFILE%"
if not exist "%PROFILE%\home" mkdir "%PROFILE%\home"
if not exist "%PROFILE%\appdata" mkdir "%PROFILE%\appdata"
echo Using EMPTY profile folder: %PROFILE%
echo Your real data stays in %USERPROFILE%\.spark and %APPDATA%\Spark Dev (not touched).
set "USERPROFILE=%PROFILE%\home"
set "HOME=%PROFILE%\home"
set "SPARK_DESKTOP_USER_DATA_DIR=%PROFILE%\appdata"
cd /d "%HERE%"
call pnpm dev:desktop
pause
