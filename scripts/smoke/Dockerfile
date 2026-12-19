FROM ubuntu:24.04
RUN apt-get update && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \
    xvfb xauth libasound2t64 libatk-bridge2.0-0t64 libatspi2.0-0t64 libgtk-3-0t64 \
    libatomic1 libcups2t64 libnss3 libgbm1 libxss1 libdrm2 fonts-dejavu-core && rm -rf /var/lib/apt/lists/*
USER 1000:1000
ENV PATH=/opt/bin:$PATH HOME=/tmp/home XDG_RUNTIME_DIR=/tmp/runtime LANG=C.UTF-8
WORKDIR /work
ENTRYPOINT ["xvfb-run", "-a", "node", "node_modules/vitest/vitest.mjs"]
