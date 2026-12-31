# A disposable desktop with unmodified Debian applications. The host provides
# Any2MCP. Build from stdin to exclude the checkout and all local data.
FROM node:22-bookworm-slim@sha256:c88745c2d38bc82ba20d2bdfdb18423b1d2b8968dbcfc6dbae140044ed14b31e
RUN apt-get -o Acquire::Retries=1 -o Acquire::http::Timeout=12 update && \
DEBIAN_FRONTEND=noninteractive apt-get -o Acquire::Retries=2 install -y --no-install-recommends \
dbus-x11 at-spi2-core python3-gi gir1.2-atspi-2.0 xvfb xauth fonts-dejavu-core \
galculator mousepad pluma mate-calc l3afpad geany && rm -rf /var/lib/apt/lists/*
USER node
WORKDIR /tmp
