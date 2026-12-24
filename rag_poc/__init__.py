"""Independent local RAG proof of concept for Yaya Little Talks.

This package is deliberately separate from the production guide retrieval
(``rag/`` and ``shared/guideProvider.mjs``).  It builds a local, versioned
SQLite index, retrieves cited evidence, supports deletion and evaluates
retrieval quality without changing the V1.0 teaching path.
"""

__all__ = ["__version__"]

__version__ = "0.2.0"
