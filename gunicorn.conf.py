"""
Gunicorn settings for Render's free tier (512 MB RAM, shared CPU).

- One worker process: the embedding model and LangChain stack are loaded once (~300 MB).
  More workers would each load their own copy and exceed 512 MB.
- gthread worker with a few threads: /stream keeps a connection open while Groq streams the answer,
  so threads let other requests (page loads, /api/status health checks) run at the same time.
- 120 s timeout: covers slow first requests and Groq retries after a rate limit.
"""
import os

bind = f"0.0.0.0:{os.environ.get('PORT', '10000')}"

workers = int(os.environ.get("WEB_CONCURRENCY", "1"))
worker_class = "gthread"
threads = int(os.environ.get("GUNICORN_THREADS", "4"))

timeout = 120
graceful_timeout = 30
keepalive = 5

# Restart the worker now and then to keep memory from creeping up over days
max_requests = 500
max_requests_jitter = 50

accesslog = "-"
errorlog = "-"
loglevel = os.environ.get("LOG_LEVEL", "info")
