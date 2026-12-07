"""FastAPI app factory for the cross-platform PyTorch inference backend."""
from worker.api.main import create_app

app = create_app(backend="pytorch")
