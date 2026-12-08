@echo off
setlocal
set "ROOT=%~dp0"
set "LOG=%ROOT%acl-setup.log"
echo START %DATE% %TIME% > "%LOG%"
"%ROOT%bin\WebRadioSandboxLauncher.exe" --setup-acl WebRadio.PluginHost >> "%LOG%" 2>&1
set "RC=%ERRORLEVEL%"
echo EXIT=%RC% >> "%LOG%"
exit /b %RC%
