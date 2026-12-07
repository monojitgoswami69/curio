"""FastAPI app factory for Apple Silicon native MLX inference."""
from worker.api.main import create_app

app = create_app(backend="mlx")
