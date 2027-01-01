# A disposable desktop with unmodified Debian applications. The host provides
# Any2MCP. Build from stdin to exclude the checkout and all local data.
# Use --target upgrade for a second editor release on Debian trixie.
FROM debian:trixie-slim@sha256:8aa5a7bf5a1955bddbe7d74fcdd0b91ab30e74362a8b73af672b0481b35b44a0 AS upgrade
RUN apt-get -o Acquire::Retries=2 -o Acquire::http::Timeout=18 -o APT::Update::Error-Mode=any update
RUN DEBIAN_FRONTEND=noninteractive apt-get -o Acquire::Retries=3 -o Acquire::http::Timeout=25 install -y --no-install-recommends \
    dbus-x11 at-spi2-core python3-gi gir1.2-atspi-2.0 xvfb xauth fonts-dejavu-core \
    geany mousepad pluma && \
    groupadd --gid 1000 app && useradd --uid 1000 --gid 1000 --no-create-home app && \
    rm -rf /var/lib/apt/lists/*
USER app
WORKDIR /tmp

FROM upgrade AS catalog
USER root
RUN apt-get -o Acquire::Retries=2 -o Acquire::http::Timeout=20 -o APT::Update::Error-Mode=any update

FROM catalog AS transfer
RUN --mount=type=cache,id=any2mcp-transfer77,target=/var/cache/apt/archives,sharing=locked \
    rm -f /etc/apt/apt.conf.d/docker-clean && \
    DEBIAN_FRONTEND=noninteractive apt-get -o Acquire::Retries=3 -o Acquire::http::Timeout=22 install --no-install-recommends -y \
    kate=4:25.04.3-2 apostrophe=3.2-3 deepin-calculator=6.5.4-1 quodlibet=4.6.0-6 x11-utils python3-chardet=5.2.0+dfsg-2 && rm -rf /var/lib/apt/lists/*
USER app

FROM transfer AS files
COPY --from=node:22-bookworm-slim@sha256:c88745c2d38bc82ba20d2bdfdb18423b1d2b8968dbcfc6dbae140044ed14b31e /usr/local/bin/node /usr/local/bin/node

FROM catalog AS qt
RUN DEBIAN_FRONTEND=noninteractive apt-get -o Acquire::Retries=3 -o Acquire::http::Timeout=25 install --no-install-recommends -y featherpad kcalc color-picker focuswriter x11-utils && rm -rf /var/lib/apt/lists/*
USER app

FROM catalog AS drafts
RUN DEBIAN_FRONTEND=noninteractive apt-get -o Acquire::Retries=3 -o Acquire::http::Timeout=24 install --no-install-recommends -y gedit gnome-calculator abiword gir1.2-gtk-3.0 && rm -rf /var/lib/apt/lists/*
USER app

FROM catalog AS blank
RUN DEBIAN_FRONTEND=noninteractive apt-get -o Acquire::Retries=3 -o Acquire::http::Timeout=24 install --no-install-recommends -y kwrite xpad x11-utils && rm -rf /var/lib/apt/lists/*
USER app

FROM catalog AS tables
RUN DEBIAN_FRONTEND=noninteractive apt-get -o Acquire::Retries=3 -o Acquire::http::Timeout=24 install --no-install-recommends -y gpick && rm -rf /var/lib/apt/lists/*
USER app

FROM catalog AS bluefish
RUN DEBIAN_FRONTEND=noninteractive apt-get -o Acquire::Retries=3 -o Acquire::http::Timeout=24 install --no-install-recommends -y bluefish && rm -rf /var/lib/apt/lists/*
USER app

FROM catalog AS panels
RUN DEBIAN_FRONTEND=noninteractive apt-get -o Acquire::Retries=3 -o Acquire::http::Timeout=24 install --no-install-recommends -y gnome-text-editor qalculate-gtk && rm -rf /var/lib/apt/lists/*
USER app

FROM catalog AS stepper
RUN DEBIAN_FRONTEND=noninteractive apt-get -o Acquire::Retries=2 -o Acquire::http::Timeout=24 install --no-install-recommends -y gnome-metronome gstreamer1.0-plugins-base && rm -rf /var/lib/apt/lists/*
USER app

FROM catalog AS dialogs
RUN DEBIAN_FRONTEND=noninteractive apt-get -o Acquire::Retries=2 -o Acquire::http::Timeout=24 install --no-install-recommends -y kcolorchooser x11-utils && rm -rf /var/lib/apt/lists/*
USER app


FROM catalog AS forms
RUN DEBIAN_FRONTEND=noninteractive apt-get -o Acquire::Retries=3 -o Acquire::http::Timeout=25 install --no-install-recommends -y gcolor3 gucharmap && rm -rf /var/lib/apt/lists/*
USER app

FROM node:22-bookworm-slim@sha256:c88745c2d38bc82ba20d2bdfdb18423b1d2b8968dbcfc6dbae140044ed14b31e AS gtk
RUN apt-get -o Acquire::Retries=1 -o Acquire::http::Timeout=12 update && \
DEBIAN_FRONTEND=noninteractive apt-get -o Acquire::Retries=2 install -y --no-install-recommends \
dbus-x11 at-spi2-core python3-gi gir1.2-atspi-2.0 xvfb xauth fonts-dejavu-core \
galculator mousepad pluma mate-calc l3afpad geany && rm -rf /var/lib/apt/lists/*
USER node
WORKDIR /tmp

FROM gtk AS earlier
USER root
RUN apt-get -o Acquire::Retries=2 -o Acquire::http::Timeout=20 -o APT::Update::Error-Mode=any update && \
    DEBIAN_FRONTEND=noninteractive apt-get -o Acquire::Retries=2 -o Acquire::http::Timeout=24 install --no-install-recommends -y gucharmap && rm -rf /var/lib/apt/lists/*
USER node

FROM gtk
