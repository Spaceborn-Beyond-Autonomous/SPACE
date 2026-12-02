@echo off
cd /d "%~dp0"
echo Starting Spaceborn Systems Studio on http://localhost:5173 ...
start "" http://localhost:5173
node server/index.js --port=5173
