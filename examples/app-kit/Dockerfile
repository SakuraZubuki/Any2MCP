# Build from stdin. The test runner streams the compiled CLI and test fixtures
# to the disposable /tmp of an offline container, without a host mount.
FROM node:22-bookworm-slim@sha256:c88745c2d38bc82ba20d2bdfdb18423b1d2b8968dbcfc6dbae140044ed14b31e
RUN --mount=type=cache,id=any2mcp-book67,target=/var/cache/apt/archives,sharing=locked \
    rm -f /etc/apt/apt.conf.d/docker-clean && \
    apt-get -o Acquire::Retries=3 -o APT::Update::Error-Mode=any update -qq && \
    DEBIAN_FRONTEND=noninteractive apt-get -o Acquire::Retries=3 install -y --no-install-recommends calibre mpd mpc taskwarrior && \
    rm -rf /var/lib/apt/lists/*
USER node
WORKDIR /tmp
