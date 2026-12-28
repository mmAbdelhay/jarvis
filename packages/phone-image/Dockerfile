# The phone's Linux. Built by build.mjs, which makes the
# context: src.tar (this repository) and image/ (the files in src/).
#
# Downloads are pinned by version and SHA-256. Packages from apt are not pinned: Debian removes old
# versions, so each archive's manifest records what was installed. Every stage that installs takes
# the package lists of the one `apt` stage, so all packs of one build agree with each other.

FROM --platform=linux/arm64 node:24-trixie@sha256:d1ad65ef0c4244223de9fb5fb5752cf756231585484fd1de67e1d66e156ca4c5 AS jarvis
RUN corepack enable
WORKDIR /src
ADD src.tar /src
ENV ELECTRON_SKIP_BINARY_DOWNLOAD=1 CI=1
RUN pnpm install --frozen-lockfile --child-concurrency=2
RUN pnpm bootstrap --pty-only
# The desktop build without the phone app's web export: browser access is off on the phone.
RUN pnpm exec tsc -b tsconfig.json \
 && (cd packages/desktop && node scripts/build-stamp.mjs && node scripts/copy-vendor.mjs) \
 && pnpm --filter @jarvis/partyline-host bundle \
 && pnpm --filter @jarvis/coedit-extension bundle \
 && pnpm --filter @jarvis/rendezvous bundle \
 && node packages/desktop/dist/src/daemon/cli/jarvisd.js --help >/dev/null
# Hoisted, because pnpm's own layout has link targets longer than the phone's tar keeps.
RUN pnpm --config.node-linker=hoisted --filter @jarvis/desktop deploy --prod --legacy /out
# `deploy` leaves out node-pty's Linux build. Then everything no ARM Linux daemon reads goes.
RUN S=$(ls -d /src/node_modules/.pnpm/node-pty@*/node_modules/node-pty) && O=/out/node_modules/node-pty \
 && mkdir -p $O/build/Release && cp $S/build/Release/pty.node $O/build/Release/ \
 && rm -rf $O/prebuilds $O/third_party $O/deps /out/src /out/renderer /out/scripts \
 && find /out -depth -type d \( -name 'darwin-*' -o -name 'win32-*' \) -exec rm -rf {} + \
 && find /out -type f \( -name '*.map' -o -name '*.dylib' -o -name '*.dll' -o -name '*.exe' -o -name '*.test.js' \) -delete \
 && find /out -type f -iname '*.md' ! -iname 'licen*' ! -iname 'notice*' -delete \
 && find /out/node_modules -depth -type d -name docs -exec rm -rf {} + \
 && cd /out && node -e "require('node-pty')"

FROM --platform=linux/arm64 node:24-trixie-slim@sha256:fc3d17e5f2086c620cceb5410af6a7b1e44e6e3079865fbd991101784c896fe6 AS apt
RUN printf '%s\n' 'path-exclude=/usr/share/man/*' 'path-exclude=/usr/share/info/*' 'path-exclude=/usr/share/doc/*' \
      'path-include=/usr/share/doc/*/copyright' > /etc/dpkg/dpkg.cfg.d/zz-nodoc \
 && apt-get update

FROM apt AS os
# Python is here and not in `base`: packs bring some of the same libraries, and a file may come from
# the shared packages or from one pack, never from both.
RUN apt-get install -y --no-install-recommends ca-certificates curl git openssh-client ripgrep procps less unzip xz-utils lsof \
 python3 python3-venv

FROM os AS base
# Skills bring Python scripts, and many MCP servers start with uvx.
RUN cd /tmp \
 && curl -fsSLo uv.tgz https://github.com/astral-sh/uv/releases/download/0.14.0/uv-aarch64-unknown-linux-gnu.tar.gz \
 && echo '8c02faed8eca1fba99194a9ee56c4795ff78d894bb28559cc2898257d7a88fef  uv.tgz' | sha256sum -c \
 && tar -xzf uv.tgz --strip-components=1 -C /usr/local/bin && rm uv.tgz \
 # A hard link from the home folder into the system is broken on the phone.
 && mkdir -p /etc/uv && echo 'link-mode = "copy"' > /etc/uv/uv.toml && uvx --version && python3 --version
RUN cd /tmp \
 && curl -fsSLO https://github.com/cli/cli/releases/download/v2.108.0/gh_2.108.0_linux_arm64.tar.gz \
 && echo '46bb1b078dc84ce817b6a14dc1eeb3e1d7c7e6c16f61a84b73ed8a2f4466df02  gh_2.108.0_linux_arm64.tar.gz' | sha256sum -c \
 && tar -xzf gh_2.108.0_linux_arm64.tar.gz && install -m 755 gh_2.108.0_linux_arm64/bin/gh /usr/local/bin/gh \
 && curl -fsSLO https://registry.npmjs.org/@anthropic-ai/claude-code-linux-arm64/-/claude-code-linux-arm64-2.1.358.tgz \
 && echo '481284aeba50821b2ba3dbd10a9e94e348f85ccc3133b9b8b50ac80123693844  claude-code-linux-arm64-2.1.358.tgz' | sha256sum -c \
 && mkdir /opt/claude && tar -xzf claude-code-linux-arm64-2.1.358.tgz -C /opt/claude --strip-components=1 \
 && ln -s /opt/claude/claude /usr/local/bin/claude && rm -rf /tmp/*
COPY --from=jarvis /out /opt/jarvis
COPY image/ /usr/local/lib/jarvis-phone/
# `jarvisd` uses exec, so no shell stays behind: Android counts every process.
# /etc/claude-code/CLAUDE.md is Claude Code's managed memory on Linux: every account reads it,
# whatever its CLAUDE_CONFIG_DIR, and it is renewed with the image.
RUN chmod 755 /usr/local/lib/jarvis-phone/jarvis-phone.mjs /usr/local/lib/jarvis-phone/browser.mjs /usr/local/lib/jarvis-phone/handoff.mjs \
 && ln -s /usr/local/lib/jarvis-phone/handoff.mjs /usr/local/bin/xdg-open && ln -s /usr/local/lib/jarvis-phone/handoff.mjs /usr/local/bin/xclip \
 && ln -s /usr/local/lib/jarvis-phone/jarvis-phone.mjs /usr/local/bin/jarvis-phone \
 && ln -s /usr/local/lib/jarvis-phone/browser.mjs /usr/local/bin/jarvis-browser \
 && mkdir -p /etc/claude-code \
 && cat /usr/local/lib/jarvis-phone/claude-phone.md /usr/local/lib/jarvis-phone/jarvis-browser.md > /etc/claude-code/CLAUDE.md \
 && printf '#!/bin/sh\nexec node /opt/jarvis/dist/src/daemon/cli/jarvisd.js "$@"\n' > /usr/local/bin/jarvisd && chmod 755 /usr/local/bin/jarvisd \
 && printf '%s\n' 'export DISABLE_AUTOUPDATER=1' 'export BROWSER=xdg-open' 'export UV_LINK_MODE=copy' 'export pnpm_config_package_import_method=copy' 'export NPM_CONFIG_PREFIX="$HOME/.npm-global"' 'export NODE_PATH=/usr/local/lib/node_modules' \
      'export PATH="$HOME/.npm-global/bin:$HOME/go/bin:$HOME/.config/composer/vendor/bin:$PATH"' > /etc/profile.d/jarvis-phone.sh \
 && mkdir -p /root/projects /root/.config/pnpm /var/lib/jarvis \
 # Android refuses hard links and proot fakes them with links to hidden files: a push into a local
 # repository then fails on a "nonexistent object". Cloning from a plain local path still fails on
 # the phone ("hardlink different from source"): use --no-hardlinks or a file:// address.
 && git config --system core.createObject rename \
 # For the same reason pnpm copies out of its store instead of linking.
 && echo 'package-import-method=copy' > /root/.config/pnpm/rc \
 && corepack enable \
 && claude --version && gh --version && jarvisd --help >/dev/null && jarvis-phone service list

# The tarball's SHA-256 below was verified against MySQL's own signature of it (key
# BCA4 3417 C3B4 85DD 128E C6D4 B7B3 B788 A8D3 785C, checked 2026-12-25).
FROM os AS mysql
RUN apt-get install -y --no-install-recommends binutils \
 && curl -fsSLo /tmp/mysql.tar.xz https://cdn.mysql.com/Downloads/MySQL-8.0/mysql-8.0.46-linux-glibc2.28-aarch64.tar.xz \
 && echo '49cda0de886b021df1c2e3e382164ca3c61e93e7e5c4ee90849e13862e30dd7f  /tmp/mysql.tar.xz' | sha256sum -c \
 && mkdir /opt/mysql && tar -xJf /tmp/mysql.tar.xz -C /opt/mysql --strip-components=1 \
      --exclude='*/mysqld-debug' --exclude='*/lib/plugin/debug' --exclude='*.a' --exclude='*/man' --exclude='*/docs' \
      --exclude='*/include' --exclude='*/mysql-test' \
 && rm /tmp/mysql.tar.xz
# Cluster and test tools a development database never runs, and the debug symbols.
RUN rm -rf /opt/mysql/bin/mysqlrouter* /opt/mysql/bin/mysql_client_test /opt/mysql/bin/mysqlxtest /opt/mysql/lib/mysqlrouter \
 && { find /opt/mysql -type f \( -perm -u+x -o -name '*.so*' \) -exec strip --strip-unneeded {} + 2>/dev/null || true; }

FROM os AS php
RUN curl -fsSLo /usr/share/keyrings/sury.gpg https://packages.sury.org/php/apt.gpg \
 && echo 'b486fd5488185c4c46467960fa69c53d5085fec492cf76b9eaf3db33561c9d7c  /usr/share/keyrings/sury.gpg' | sha256sum -c \
 && echo 'deb [signed-by=/usr/share/keyrings/sury.gpg] https://packages.sury.org/php/ trixie main' > /etc/apt/sources.list.d/php.list \
 && apt-get update \
 && apt-get install -y --no-install-recommends php8.2-cli php8.2-mysql php8.2-redis php8.2-xml php8.2-mbstring php8.2-curl \
      php8.2-zip php8.2-gd php8.2-intl php8.2-bcmath redis-server libaio1t64 libnuma1 libncurses6 \
 && ln -sf libaio.so.1t64 /usr/lib/aarch64-linux-gnu/libaio.so.1 \
 && printf 'pdo_mysql.default_socket=/tmp/mysql.sock\nmysqli.default_socket=/tmp/mysql.sock\n' > /etc/php/8.2/cli/conf.d/99-jarvis-phone.ini \
 && cd /tmp \
 && curl -fsSLo composer https://getcomposer.org/download/2.11.4/composer.phar \
 && echo '564e8ef1c09f08d3e3244b652e61379ee5153a8ea014debce0490ac9f81ec8de  composer' | sha256sum -c \
 && install -m 755 composer /usr/local/bin/composer \
 && curl -fsSLo /usr/local/bin/meilisearch https://github.com/meilisearch/meilisearch/releases/download/v1.45.2/meilisearch-linux-aarch64 \
 && echo '59fbac6c789ad6abbeb40647fc57291125ff0d728f7a5e481eaddaa502cbcdbb  /usr/local/bin/meilisearch' | sha256sum -c \
 && chmod 755 /usr/local/bin/meilisearch \
 && curl -fsSLo mailpit.tgz https://github.com/axllent/mailpit/releases/download/v1.35.1/mailpit-linux-arm64.tar.gz \
 && echo '50d1fbf5d9bb63c0eb283ec6061ae3bbe22ad37ec18115687303355514730874  mailpit.tgz' | sha256sum -c \
 && tar -xzf mailpit.tgz -C /usr/local/bin mailpit && rm -rf /tmp/*
COPY --from=mysql /opt/mysql /opt/mysql
RUN for b in mysql mysqldump mysqladmin mysqld; do ln -s /opt/mysql/bin/$b /usr/local/bin/$b; done \
 && php -m && composer --version && mysqld --version && mysql --version && meilisearch --version && mailpit version --no-release-check

FROM os AS go
RUN apt-get install -y --no-install-recommends mariadb-server mariadb-client \
 && curl -fsSLo /tmp/go.tgz https://go.dev/dl/go1.27.5.linux-arm64.tar.gz \
 && echo '6646f0fca41f88090aef3ebbfc2b93a80b33c329f16f8a140302809eea0ebbdb  /tmp/go.tgz' | sha256sum -c \
 && tar -xzf /tmp/go.tgz -C /usr/local && rm -rf /tmp/go.tgz /usr/local/go/test /usr/local/go/api /usr/local/go/doc \
 && printf '[client-mariadb]\nsocket=/tmp/mariadb.sock\n' > /etc/mysql/mariadb.conf.d/99-jarvis-phone.cnf \
 && ln -s /usr/local/go/bin/go /usr/local/bin/go && ln -s /usr/local/go/bin/gofmt /usr/local/bin/gofmt \
 && go version && mariadbd --version

FROM os AS browser
RUN apt-get install -y --no-install-recommends chromium ffmpeg fonts-liberation fonts-dejavu-core fonts-noto-core \
 && cd /tmp \
 && curl -fsSLo playwright-core.tgz https://registry.npmjs.org/playwright-core/-/playwright-core-1.66.1.tgz \
 && echo '278b23535e0c0047aba3e773dc6733320afcc029d045664ee56b6e0d272ec743  playwright-core.tgz' | sha256sum -c \
 && npm install -g --offline ./playwright-core.tgz && npm cache clean --force && rm -rf /tmp/* \
 && find /usr/local/lib/node_modules/playwright-core -name '*.map' -delete \
 # Node looks here by itself, so `require("playwright-core")` works without NODE_PATH too.
 && mkdir -p /usr/local/lib/node && ln -s ../node_modules/playwright-core /usr/local/lib/node/playwright-core \
 # Android kills processes past about 32, and Chromium alone would start a dozen.
 && printf '%s\n' 'CHROMIUM_FLAGS="$CHROMIUM_FLAGS --no-zygote --renderer-process-limit=1 --in-process-gpu"' > /etc/chromium.d/jarvis-phone \
 && chromium --version

# The editor and database pages (packages/platform/src/code-server.ts, dbgate.ts). The versions
# are the ones on the laptop. dbgate-serve's own dependencies are pinned by dbgate/package-lock.json.
FROM os AS editor
RUN cd /tmp \
 && curl -fsSLO https://github.com/coder/code-server/releases/download/v4.112.0/code-server-4.112.0-linux-arm64.tar.gz \
 && echo '9b58b51f3d223a4f4b27d75550dd385c638aeee017342436cdc027ab6cd3a5d9  code-server-4.112.0-linux-arm64.tar.gz' | sha256sum -c \
 && mkdir /opt/code-server && tar -xzf code-server-4.112.0-linux-arm64.tar.gz -C /opt/code-server --strip-components=1 \
 && ln -s /opt/code-server/bin/code-server /usr/local/bin/code-server && rm -rf /tmp/*
# Built-in extensions that sign in to services, run build tools or debug: none is needed to read and
# edit files, and several start processes of their own.
RUN cd /opt/code-server/lib/vscode/extensions \
 && rm -rf npm grunt gulp jake debug-auto-launch debug-server-ready github github-authentication microsoft-authentication \
      tunnel-forwarding ms-vscode.js-debug ms-vscode.js-debug-companion ms-vscode.vscode-js-profile-table mermaid-chat-features \
 && find /opt/code-server -type f -name '*.map' -delete \
 && code-server --version
COPY dbgate/ /opt/dbgate/
# --ignore-scripts: the only install scripts are optional native drivers for servers the phone lacks.
RUN cd /opt/dbgate && npm ci --omit=dev --ignore-scripts --no-audit --no-fund && npm cache clean --force \
 && find /opt/dbgate -type f \( -name '*.map' -o -name '*.dylib' -o -name '*.dll' -o -name '*.exe' \) -delete \
 && install -m 755 dbgate-serve.sh /usr/local/bin/dbgate-serve \
 && install -m 644 phone.js node_modules/dbgate-web/public/jarvis-phone.js \
 && sed -i 's#<script defer src="build/bundle.js"></script>#<script src="jarvis-phone.js"></script>&#' node_modules/dbgate-web/public/index.html \
 && grep -q 'jarvis-phone.js' node_modules/dbgate-web/public/index.html
# Closes the side bar when a file opens, for a phone's width.
COPY editor-extension/ /opt/code-server/lib/vscode/extensions/jarvis-phone-layout/
# DbGate takes no bind address and listens on every interface, the phone's Wi-Fi included.
RUN M=/opt/dbgate/node_modules/dbgate-api/src/main.js \
 && sed -i "s/server\.listen(port, () => {/server.listen(port, '127.0.0.1', () => {/" $M \
 && grep -q "server.listen(port, '127.0.0.1', () => {" $M \
 && node -e "new (require('/opt/dbgate/node_modules/better-sqlite3'))(':memory:')"

# The other coding CLIs: each one's official ARM Linux package. Their own updaters stay off, as
# the image is replaced as a whole.
FROM os AS copilot
RUN cd /tmp \
 && curl -fsSLO https://registry.npmjs.org/@github/copilot-linux-arm64/-/copilot-linux-arm64-1.0.129.tgz \
 && echo '1bc81a192e5f7088b878f95cd77d26c937cad449d034f970d8ee8a1ba36eb4a4  copilot-linux-arm64-1.0.129.tgz' | sha256sum -c \
 && mkdir /opt/copilot && tar -xzf copilot-linux-arm64-1.0.129.tgz -C /opt/copilot --strip-components=1 \
 && printf '#!/bin/sh\nexport COPILOT_AUTO_UPDATE=false\nexec /opt/copilot/copilot "$@"\n' > /usr/local/bin/copilot \
 && chmod 755 /usr/local/bin/copilot && rm -rf /tmp/* && copilot --version && rm -rf /root/.copilot /root/.cache

FROM os AS codex
RUN cd /tmp \
 && curl -fsSLO https://registry.npmjs.org/@openai/codex/-/codex-0.180.0-linux-arm64.tgz \
 && echo 'c023b0091a4ecbd300f3dccdda38c65b325149569afd3b23878a151ee6372c12  codex-0.180.0-linux-arm64.tgz' | sha256sum -c \
 && mkdir /opt/codex && tar -xzf codex-0.180.0-linux-arm64.tgz -C /opt/codex --strip-components=1 \
 && rm -rf /opt/codex/vendor/*/codex-resources/voice \
 && ln -s /opt/codex/vendor/aarch64-unknown-linux-musl/bin/codex /usr/local/bin/codex \
 && rm -rf /tmp/* && codex --version && rm -rf /root/.codex

# The base archive alone, so it can be had before the packs are built.
FROM apt AS base-packer
ARG VERSION=dev
COPY --from=os / /roots/os/
COPY --from=base / /roots/base/
COPY image/pack.mjs image/packs.mjs /packer/
RUN node /packer/pack.mjs /roots /out "$VERSION"

FROM scratch AS out-base
COPY --from=base-packer /out/ /

FROM apt AS packer
ARG VERSION=dev
COPY --from=os / /roots/os/
COPY --from=base / /roots/base/
COPY --from=php / /roots/php/
COPY --from=go / /roots/go/
COPY --from=browser / /roots/browser/
COPY --from=editor / /roots/editor/
COPY --from=copilot / /roots/copilot/
COPY --from=codex / /roots/codex/
COPY image/pack.mjs image/packs.mjs /packer/
RUN node /packer/pack.mjs /roots /out "$VERSION" php go browser editor copilot codex

FROM scratch AS out
COPY --from=packer /out/ /
