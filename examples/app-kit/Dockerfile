# Build from stdin. The test runner streams the compiled CLI and test fixtures
# to the disposable /tmp of an offline container, without a host mount.
FROM node:22-bookworm-slim@sha256:c88745c2d38bc82ba20d2bdfdb18423b1d2b8968dbcfc6dbae140044ed14b31e AS node22
FROM debian:trixie-slim@sha256:8aa5a7bf5a1955bddbe7d74fcdd0b91ab30e74362a8b73af672b0481b35b44a0 AS playlists
RUN --mount=type=cache,id=any2mcp-playlists70,target=/var/cache/apt/archives,sharing=locked \
    rm -f /etc/apt/apt.conf.d/docker-clean && \
    apt-get -o Acquire::Retries=3 -o APT::Update::Error-Mode=any update -qq && \
    DEBIAN_FRONTEND=noninteractive apt-get -o Acquire::Retries=3 install -y --no-install-recommends mpd mpc libstdc++6 && \
    rm -rf /var/lib/apt/lists/* && \
    groupadd --gid 1000 node && useradd --uid 1000 --gid 1000 --create-home node
COPY --from=node22 /usr/local/bin/node /usr/local/bin/node
USER node
WORKDIR /tmp
RUN node -e 'require("node:assert/strict").equal(process.versions.node.split(".")[0], "22")' && \
    /usr/bin/mpc help | grep -F addplaylist && dpkg-query -W mpd mpc

FROM debian:trixie-slim@sha256:8aa5a7bf5a1955bddbe7d74fcdd0b91ab30e74362a8b73af672b0481b35b44a0 AS calendar
RUN --mount=type=cache,id=any2mcp-calendar71,target=/var/cache/apt/archives,sharing=locked \
    rm -f /etc/apt/apt.conf.d/docker-clean && \
    apt-get -o Acquire::Retries=3 -o APT::Update::Error-Mode=any update -qq && \
    DEBIAN_FRONTEND=noninteractive apt-get -o Acquire::Retries=3 install -y --no-install-recommends khal todoman libstdc++6 && \
    rm -rf /var/lib/apt/lists/* && \
    groupadd --gid 1000 node && useradd --uid 1000 --gid 1000 --create-home node
COPY --from=node22 /usr/local/bin/node /usr/local/bin/node
USER node
WORKDIR /tmp
RUN node -e 'require("node:assert/strict").equal(process.versions.node.split(".")[0], "22")' && \
    /usr/bin/todoman --version && /usr/bin/khal --version && /usr/bin/khal new --help >/dev/null && /usr/bin/khal list --help | grep -F -- --json

# Two reviewed local translators. Build with just this file and the two .mjs files.
FROM debian:trixie-slim@sha256:8aa5a7bf5a1955bddbe7d74fcdd0b91ab30e74362a8b73af672b0481b35b44a0 AS desktop-tools
RUN --mount=type=cache,id=any2mcp-desktop-tools,target=/var/cache/apt/archives,sharing=locked \
    rm -f /etc/apt/apt.conf.d/docker-clean && \
    apt-get -o Acquire::Retries=3 -o APT::Update::Error-Mode=any update -qq && \
    DEBIAN_FRONTEND=noninteractive apt-get -o Acquire::Retries=3 install -y --no-install-recommends \
        audacious audacious-plugins dbus-daemon timewarrior libstdc++6 && \
    rm -rf /var/lib/apt/lists/* && \
    groupadd --gid 1000 node && useradd --uid 1000 --gid 1000 --create-home node
COPY --from=node22 /usr/local/bin/node /usr/local/bin/node
USER node
WORKDIR /tmp

FROM desktop-tools AS bridges
COPY --chown=0:0 --chmod=0555 queue.mjs interval.mjs /opt/

FROM node22 AS collection
RUN --mount=type=cache,id=any2mcp-book67,target=/var/cache/apt/archives,sharing=locked \
    rm -f /etc/apt/apt.conf.d/docker-clean && \
    apt-get -o Acquire::Retries=3 -o APT::Update::Error-Mode=any update -qq && \
    DEBIAN_FRONTEND=noninteractive apt-get -o Acquire::Retries=3 install -y --no-install-recommends calibre mpd mpc taskwarrior && \
    rm -rf /var/lib/apt/lists/*
USER node
WORKDIR /tmp
