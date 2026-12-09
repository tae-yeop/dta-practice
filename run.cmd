@echo off
setlocal EnableExtensions DisableDelayedExpansion
set "DTI_PYTHON=%~dp0.venv\Scripts\python.exe"
if not exist "%DTI_PYTHON%" (
    echo Project Python is missing. See README.md for setup. 1>&2
    if "%~1"=="" pause
    exit /b 1
)

if "%~1"=="" goto workbench
if /i "%~1"=="--port" goto workbench
set "PYTHONPATH=%~dp0;%PYTHONPATH%"
"%DTI_PYTHON%" -m dti_tool %*
exit /b %errorlevel%

:workbench
"%DTI_PYTHON%" "%~dp0scripts\serve_web.py" --open-browser %*
set "DTI_EXIT=%errorlevel%"
if not "%DTI_EXIT%"=="0" if "%~1"=="" pause
exit /b %DTI_EXIT%
