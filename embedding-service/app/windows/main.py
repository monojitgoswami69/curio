"""Run the shared service with the default SentenceTransformers/PyTorch backend."""
from ..config import Settings
from ..main import create_app

settings = Settings()
app = create_app(backend="pytorch", settings=settings, active_slots=2)
