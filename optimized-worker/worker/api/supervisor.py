"""Run the API and ingestion worker as monitored sibling processes."""
from __future__ import annotations

import os
import platform
from pathlib import Path
import signal
import subprocess
import sys
import time
from dotenv import load_dotenv


def run() -> int:
    project_root = Path(__file__).resolve().parents[3]
    load_dotenv(project_root / ".env.local")
    load_dotenv(project_root / ".env")
    port = os.environ.get("PORT") or os.environ.get("EMBEDDING_PORT") or "8100"
    backend = (os.environ.get("EMBEDDING_BACKEND") or ("mlx" if platform.system() == "Darwin" else "pytorch")).lower()
    if backend not in {"mlx", "pytorch"}:
        raise ValueError("EMBEDDING_BACKEND must be 'mlx' or 'pytorch'")
    if backend == "mlx" and platform.system() != "Darwin":
        raise RuntimeError("The MLX backend only runs natively on Apple Silicon macOS")
    # In unified deployments all embedding calls stay inside this service.
    # Do not let a stale remote embedding URL bypass the local inference API.
    os.environ["LOCAL_EMBEDDING_URL"] = f"http://127.0.0.1:{port}"
    processes: list[subprocess.Popen] = []
    stopping = False

    def stop_children(_signum, _frame):
        nonlocal stopping
        stopping = True
        for child in processes:
            if child.poll() is None:
                child.terminate()

    signal.signal(signal.SIGTERM, stop_children)
    signal.signal(signal.SIGINT, stop_children)
    api_module = "worker.api.mac.main" if backend == "mlx" else "worker.api.windows.main" if platform.system() == "Windows" else "worker.api.main"
    processes.append(subprocess.Popen([
        sys.executable, "-m", "uvicorn", f"{api_module}:app",
        "--host", os.environ.get("CURIO_BIND_HOST", "0.0.0.0"), "--port", port,
    ]))
    processes.append(subprocess.Popen([sys.executable, "-m", "worker.main"]))
    try:
        while not stopping:
            for child in processes:
                code = child.poll()
                if code is not None:
                    stop_children(signal.SIGTERM, None)
                    deadline = time.monotonic() + 20
                    for sibling in processes:
                        if sibling.poll() is None:
                            try:
                                sibling.wait(timeout=max(0, deadline - time.monotonic()))
                            except subprocess.TimeoutExpired:
                                sibling.kill()
                    return code if code != 0 else 1
            time.sleep(0.25)
        for child in processes:
            if child.poll() is None:
                try:
                    child.wait(timeout=20)
                except subprocess.TimeoutExpired:
                    child.kill()
        return 0
    finally:
        for child in processes:
            if child.poll() is None:
                child.terminate()


if __name__ == "__main__":
    raise SystemExit(run())
