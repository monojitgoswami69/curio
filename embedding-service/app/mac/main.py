"""Run the shared service with native MLX inference on Apple Silicon."""
from ..config import MacSettings
from ..main import create_app

settings = MacSettings()
app = create_app(backend="mlx", settings=settings, active_slots=1)
