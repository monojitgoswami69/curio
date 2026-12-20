"""
OCR wrapper — pytesseract with singleton initialization.
"""
from __future__ import annotations

import logging
from typing import Optional

from PIL import Image
import io

logger = logging.getLogger(__name__)
MAX_OCR_PIXELS = 16_000_000

_tesseract_langs: Optional[str] = None


def _get_langs() -> str:
    global _tesseract_langs
    if _tesseract_langs is None:
        from .config import get_settings
        _tesseract_langs = get_settings().tesseract_langs
    return _tesseract_langs


def ocr_image_buffer(image_bytes: bytes) -> str:
    """Run OCR on an image buffer. Returns extracted text."""
    with Image.open(io.BytesIO(image_bytes)) as img:
        return ocr_pil_image(img)


def ocr_pil_image(img: Image.Image) -> str:
    """Run OCR on a PIL Image."""
    import pytesseract

    if img.width * img.height > MAX_OCR_PIXELS:
        raise ValueError('Image exceeds the 16 megapixel OCR limit. Resize it and upload again.')
    langs = _get_langs()
    try:
        return pytesseract.image_to_string(img, lang=langs, timeout=30).strip()
    except pytesseract.TesseractError:
        if langs == 'eng':
            raise
        logger.warning('Configured OCR language data unavailable; retrying with English')
        return pytesseract.image_to_string(img, lang='eng', timeout=30).strip()
