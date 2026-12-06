#!/usr/bin/env bash
set -e

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$SCRIPT_DIR"

# Include local Node.js installation if not already in PATH
if ! command -v npm >/dev/null 2>&1 && [ -d "/home/mightyg0rilla/nodejs/bin" ]; then
  export PATH="/home/mightyg0rilla/nodejs/bin:$PATH"
fi

echo "==================================================="
echo "          Starting Wondersale System"
echo "==================================================="
echo ""

# 1. Verify Python
if command -v python3 >/dev/null 2>&1; then
  PYTHON_CMD="python3"
elif command -v python >/dev/null 2>&1; then
  PYTHON_CMD="python"
else
  echo "[!] Python 3.10+ is not found on your PATH."
  exit 1
fi

# 2. Setup Python Virtual Environment (backend/venv)
if [ ! -x "backend/venv/bin/python" ]; then
  echo "[*] Creating Python virtual environment in backend/venv..."
  "$PYTHON_CMD" -m venv backend/venv
fi

if ! backend/venv/bin/python -c "import django" >/dev/null 2>&1; then
  echo "[*] Installing backend dependencies from backend/requirements.txt..."
  backend/venv/bin/python -m pip install --upgrade pip
  backend/venv/bin/pip install -r backend/requirements.txt
fi

# 3. Verify Node.js / npm
if ! command -v npm >/dev/null 2>&1; then
  echo "[!] Node.js / npm was not found on your PATH."
  exit 1
fi

# 4. Install frontend dependencies if missing
if [ ! -d "frontend/node_modules/vite" ]; then
  echo "[*] Installing OS Frontend dependencies..."
  (cd frontend && npm install)
fi

# 5. Install website dependencies if missing
if [ ! -d "website/node_modules/next" ]; then
  echo "[*] Installing Website dependencies..."
  (cd website && npm install)
fi

# 6. Ensure media directory exists and run migrations
mkdir -p backend/media
echo "[*] Checking and applying database migrations..."
backend/venv/bin/python backend/manage.py migrate --no-input

PIDS=()
cleanup() {
  echo ""
  echo "[*] Stopping Wondersale servers..."
  for pid in "${PIDS[@]}"; do
    kill "$pid" 2>/dev/null || true
  done
  wait 2>/dev/null || true
  echo "[*] All servers stopped."
}
trap cleanup INT TERM EXIT

# 7. Start Django API Backend (port 8000)
echo "[*] Starting Django API Backend on http://127.0.0.1:8000/"
(cd backend && ./venv/bin/python manage.py runserver 0.0.0.0:8000) &
PIDS+=($!)

# 8. Start OS App (React/Vite on port 5173)
echo "[*] Starting OS App (Vite) on http://localhost:5173/"
(cd frontend && npm run dev -- --host 0.0.0.0 --port 5173) &
PIDS+=($!)

# 9. Start Public Website (Next.js on port 3000)
echo "[*] Starting Public Website (Next.js) on http://localhost:3000/"
(cd website && npm run dev -- --hostname 0.0.0.0 --port 3000) &
PIDS+=($!)

echo ""
echo "==================================================="
echo "  Wondersale is running! Press Ctrl+C to stop all."
echo "  - POS / Admin App : http://localhost:5173"
echo "  - Public Website  : http://localhost:3000"
echo "  - Django API      : http://localhost:8000"
echo "==================================================="

wait
