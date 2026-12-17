# Pinned environment for `npm run test:visual`. LibreOffice renders the
# reference PDFs, and its output depends on installed fonts: with identical
# LibreOffice 26.2.6.3, Carlito vs Noto Sans fallback moved the chart page
# reference by 0.092 RMSE. Pin everything so references are reproducible.
# Noto Color Emoji and Noto Sans CJK serve the WASM emoji/CJK deck; adding them
# left every Puppeteer score of `npm run test:visual` unchanged (all 237 lines).
FROM ubuntu:26.04@sha256:6a06111c3b0a8600feadb270aec771dc239bf407b25625f93f44ab00e11f4d3c
LABEL org.opencontainers.image.source=https://github.com/tomast1337/Puppeter-PptxGenJS

ARG APT_SNAPSHOT=20261110T000000Z
ENV DEBIAN_FRONTEND=noninteractive

# snapshot.ubuntu.com intermittently fails TLS/fetches or stalls mid-download: retry, and drop a
# stalled connection after 30s (apt's default is 120s per attempt) so the retry starts sooner.
# Every package below comes from main or universe; without restricted and multiverse, a missing
# index of those (the snapshot has served 404/503 for -updates/multiverse, -security/restricted)
# cannot fail `apt-get update`. The -updates/-security pockets stay: they hold the pinned versions.
RUN sed -i 's/^Components: .*/Components: main universe/' /etc/apt/sources.list.d/ubuntu.sources \
    && printf 'Acquire::Retries "5";\nAcquire::http::Timeout "30";\nAcquire::https::Timeout "30";\n' > /etc/apt/apt.conf.d/80-retries \
    && apt-get update \
    && apt-get install --yes --no-install-recommends ca-certificates \
    && apt-get update --snapshot "$APT_SNAPSHOT" \
    && apt-get install --yes --no-install-recommends --snapshot "$APT_SNAPSHOT" \
        curl unzip \
        imagemagick libreoffice-impress poppler-utils \
        fonts-crosextra-carlito fonts-crosextra-caladea fonts-liberation fonts-dejavu-core \
        fonts-noto-color-emoji fonts-noto-cjk \
        libnss3 libatk1.0-0t64 libatk-bridge2.0-0t64 libcups2t64 libdrm2 libxkbcommon0 \
        libxcomposite1 libxdamage1 libxfixes3 libxrandr2 libgbm1 libasound2t64 libpango-1.0-0 libcairo2 \
    && rm -rf /var/lib/apt/lists/*

# Declared here, after the apt layer, so a Node bump keeps that layer cached.
# Node.js runs the suites (with npm, which it ships); CI's jobs use the same major.
ARG NODE_VERSION=24.24.0
# sha256 of node-v24.24.0-linux-x64.tar.gz, from the release's SHASUMS256.txt; bump with NODE_VERSION.
ARG NODE_SHA256=dde10a3a9dc4b3a942ecd0aef322dd9ed3ad869eebe7988cfba8101efd6ea937
RUN curl -fsSL "https://nodejs.org/dist/v${NODE_VERSION}/node-v${NODE_VERSION}-linux-x64.tar.gz" -o /tmp/node.tar.gz \
    && echo "${NODE_SHA256}  /tmp/node.tar.gz" | sha256sum -c - \
    && tar -xzf /tmp/node.tar.gz -C /usr/local --strip-components=1 --exclude='*.md' --exclude=LICENSE \
    && rm /tmp/node.tar.gz \
    && node --version

# Dependencies (and Puppeteer's Chromium) come from the lockfile; source is mounted at run time.
ENV PUPPETEER_CACHE_DIR=/opt/puppeteer
WORKDIR /deps
COPY package.json package-lock.json ./
# Every workspace manifest and the native platform packages the lockfile links, or npm ci rejects the lockfile
# (keep in sync with packages/ and examples/).
COPY examples/package.json examples/
COPY packages/diff/package.json packages/diff/
COPY packages/model/package.json packages/model/
COPY packages/native/package.json packages/native/
COPY packages/native-darwin-arm64/package.json packages/native-darwin-arm64/
COPY packages/native-darwin-x64/package.json packages/native-darwin-x64/
COPY packages/native-linux-arm64-gnu/package.json packages/native-linux-arm64-gnu/
COPY packages/native-linux-arm64-musl/package.json packages/native-linux-arm64-musl/
COPY packages/native-linux-x64-gnu/package.json packages/native-linux-x64-gnu/
COPY packages/native-linux-x64-musl/package.json packages/native-linux-x64-musl/
COPY packages/native-win32-x64-msvc/package.json packages/native-win32-x64-msvc/
COPY packages/pdfkit/package.json packages/pdfkit/
COPY packages/pptxgenjs/package.json packages/pptxgenjs/
COPY packages/puppeteer/package.json packages/puppeteer/
COPY packages/react/package.json packages/react/
COPY packages/wasm/package.json packages/wasm/
# Only chrome-headless-shell is used (packages/puppeteer/src/browser.ts); skipping full Chrome saves ~360MB.
RUN PUPPETEER_CHROME_SKIP_DOWNLOAD=true npm ci --no-audit --no-fund && rm -rf /root/.npm && chmod -R a+rX /deps /opt/puppeteer

# Runs as the host user so artifacts stay owned by them.
RUN mkdir -m 1777 /work
ENV HOME=/tmp TMPDIR=/out
WORKDIR /work
CMD ["sh", "-c", "tar -C /repo --exclude=./node_modules --exclude=./.git --exclude=./dist --exclude=./.visual-parity --exclude=./crates/target --exclude=./.claude --exclude=./notes -cf - . | tar --no-overwrite-dir -xf - && ln -s /deps/node_modules node_modules && set -- ${VISUAL_SCRIPT:-test:visual} && case $1 in *.ts) exec node --import ./scripts/sourceHooks.ts \"$@\" ;; *) script=$1 && shift && exec npm run --silent \"$script\" -- \"$@\" ;; esac"]
