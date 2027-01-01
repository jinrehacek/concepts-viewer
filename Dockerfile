# syntax=docker/dockerfile:1

# The browser code is TypeScript. esbuild compiles it here, so Node stays out of the runtime image.
# Its output runs anywhere, so a multi-platform build does it once, on the builder's own platform.
FROM --platform=$BUILDPLATFORM node:26-trixie-slim AS web
WORKDIR /src
COPY package.json package-lock.json tsconfig.json ./
RUN --mount=type=cache,target=/root/.npm npm ci --ignore-scripts --no-audit --no-fund
COPY app/static app/static
RUN npm run build

FROM python:3.13-slim
COPY --from=ghcr.io/astral-sh/uv:0.13.13 /uv /usr/local/bin/uv
ENV UV_COMPILE_BYTECODE=1 UV_LINK_MODE=copy UV_PYTHON_DOWNLOADS=never UV_PROJECT_ENVIRONMENT=/venv
COPY pyproject.toml uv.lock /tmp/
RUN --mount=type=cache,target=/root/.cache/uv cd /tmp && uv sync --frozen --no-dev --no-install-project
COPY app /app
COPY --from=web /src/app/static /app/static
WORKDIR /app
# A new named volume copies this folder's owner, so the server can write to it.
RUN install -d -o 1000 -g 1000 /data
USER 1000:1000
ENV PATH=/venv/bin:$PATH PYTHONUNBUFFERED=1
HEALTHCHECK --start-period=4m --interval=30s --timeout=3s CMD python -c "import urllib.request as u; u.urlopen('http://127.0.0.1:8000/healthz', timeout=2)"
CMD ["python", "server.py"]
