@echo off
cd /d "%~dp0"
python -c "import yt_dlp, imageio_ffmpeg, fastapi, uvicorn, multipart, PyQt6" >nul 2>&1
if errorlevel 1 (
    echo Installing Media Studio PRO Bridge dependencies...
    python -m pip install yt-dlp imageio-ffmpeg fastapi uvicorn python-multipart PyQt6
)
echo Starting Media Studio PRO Chrome Companion Bridge on http://127.0.0.1:17420 ...
python bridge.py
pause
