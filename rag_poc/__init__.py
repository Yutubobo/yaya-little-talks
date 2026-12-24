"""Independent local RAG proof of concept for Yaya Little Talks.

This package is deliberately separate from the production guide retrieval
(``rag/`` and ``shared/guideProvider.mjs``).  Stage 1 only builds a local,
versioned SQLite index and never changes the V1.0 teaching path.
"""

__all__ = ["__version__"]

__version__ = "0.1.0"
