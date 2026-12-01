@echo off
cd /d "%~dp0"

if not exist "node_modules" (
  echo First run: installing dependencies, this may take a few minutes...
  call pnpm install
)

echo.
echo   humblox is starting at http://127.0.0.1:5273/
echo   The browser will open automatically.
echo.
echo   Keep this window open while you use it.
echo   Close this window to stop the server.
echo.

call npx vite --port 5273 --open

pause
