@echo off
cd /d "%~dp0"

echo Checking Python packages for Media Studio PRO Bridge...
python -c "import yt_dlp, imageio_ffmpeg, fastapi, uvicorn, multipart, PyQt6" >nul 2>&1
if errorlevel 1 (
    echo Installing required Python packages...
    python -m pip install yt-dlp imageio-ffmpeg fastapi uvicorn python-multipart PyQt6
)

set "HOST_BAT=%~dp0native_host.bat"
set "HOST_JSON=%~dp0com.mediastudiopro.bridge.json"

python -c "import json, pathlib; p = pathlib.Path(r'%HOST_JSON%'); p.write_text(json.dumps({'name': 'com.mediastudiopro.bridge', 'description': 'On-demand launcher for Media Studio PRO Chrome Bridge', 'path': r'%HOST_BAT%', 'type': 'stdio', 'allowed_origins': ['chrome-extension://jobckbhopmhbggfalajkijjjdipanmme/']}, indent=2), encoding='utf-8')"

reg add "HKCU\Software\Google\Chrome\NativeMessagingHosts\com.mediastudiopro.bridge" /ve /t REG_SZ /d "%HOST_JSON%" /f >nul
reg add "HKCU\Software\Microsoft\Edge\NativeMessagingHosts\com.mediastudiopro.bridge" /ve /t REG_SZ /d "%HOST_JSON%" /f >nul
reg add "HKCU\Software\BraveSoftware\Brave-Browser\NativeMessagingHosts\com.mediastudiopro.bridge" /ve /t REG_SZ /d "%HOST_JSON%" /f >nul

echo.
echo Auto-launch installed successfully!
echo Chrome will now start the companion bridge automatically when you open Media Studio PRO,
echo and shut it down cleanly after 5 minutes when idle. Nothing runs 24/7!
pause
