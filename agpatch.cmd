@echo off
setlocal
node "%~dp0bin\agpatch.cjs" %*
exit /b %ERRORLEVEL%
