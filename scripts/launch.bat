@echo off
setlocal DisableDelayedExpansion

if not defined MY_CLAUDE_COMMAND goto missing
if not exist "%MY_CLAUDE_COMMAND%" goto missing

powershell.exe -NoLogo -NoProfile -Command "& $env:MY_CLAUDE_COMMAND; exit $LASTEXITCODE"
set "LAUNCH_EXIT_CODE=%ERRORLEVEL%"
if "%LAUNCH_EXIT_CODE%"=="0" goto finished

echo ERROR: Claude Code exited with code %LAUNCH_EXIT_CODE%.
echo Check the launcher environment and try again.
echo Press any key to close this terminal.
pause >nul
goto finished

:missing
echo ERROR: The private Claude Code command is missing or not configured.
echo Install or repair the environment from the launcher and try again.
echo Press any key to close this terminal.
pause >nul
set "LAUNCH_EXIT_CODE=1"

:finished
endlocal & exit /b %LAUNCH_EXIT_CODE%
