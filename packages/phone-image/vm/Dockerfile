# The small Linux Jarvis starts with on an iPhone or iPad: Debian's own kernel, the modules it needs,
# and the programs of `init`. Built by scripts/ios-linux.mjs.
FROM --platform=linux/arm64 debian:trixie-slim@sha256:faa19aad47c2bab02ff384beff2e98af8a452d6a089015a639b502e123d48979 AS kit
RUN apt-get update && apt-get install -y --no-install-recommends busybox-static e2fsprogs tar kmod cpio gzip xz-utils ca-certificates curl
ARG KERNEL=linux-image-6.12.122+deb13-arm64_6.12.122-1_arm64.deb
ARG KERNEL_SHA256=38ed37c64600197d536b267dd11c650868f08c473b0a9b0c20b9ad90931c6911
RUN cd /tmp && curl -fsSLo kernel.deb "https://deb.debian.org/debian-security/pool/updates/main/l/linux-signed-arm64/$(echo $KERNEL | sed 's/+/%2b/')" \
 && echo "$KERNEL_SHA256  kernel.deb" | sha256sum -c && dpkg-deb -x kernel.deb /kernel
COPY init agent.mjs modules /in/
RUN set -e; release=$(ls /kernel/usr/lib/modules); mkdir -p /root-fs/bin /root-fs/modules /root-fs/lib /out; cd /root-fs; \
 depmod -b /kernel/usr "$release"; \
 grep -v '^#' /in/modules | while read -r name; do modprobe -d /kernel/usr -S "$release" --show-depends "$name"; done \
  | sed -n 's/^insmod \([^ ]*\).*/\1/p' | awk '!seen[$0]++' | while read -r file; do \
    plain=$(basename "$file" .xz); case $file in *.xz) xz -dc "$file" > "modules/$plain" ;; *) cp "$file" "modules/$plain" ;; esac; echo "$plain"; done > modules/order; \
 cp /usr/bin/busybox bin/busybox; cp /in/init init; cp /in/agent.mjs agent.mjs; chmod 755 init; \
 for program in /usr/sbin/mke2fs /usr/sbin/e2fsck /usr/bin/tar; do cp "$program" bin/; \
  ldd "$program" | sed -n 's/.*=> \(\/[^ ]*\).*/\1/p;s/^\t\(\/[^ ]*\) .*/\1/p' | while read -r library; do mkdir -p ".$(dirname "$library")"; cp -L "$library" ".$library"; done; done; \
 cp /etc/mke2fs.conf /tmp/ && mkdir -p etc && cp /etc/mke2fs.conf etc/; \
 find . -exec touch -hd @0 {} +; find . | LC_ALL=C sort | cpio -o -H newc --quiet --reproducible | gzip -9n > /out/initrd.img; \
 gzip -9nc /kernel/boot/vmlinuz-* > /out/vmlinuz; echo "$release" > /out/release; wc -l < modules/order
FROM scratch
COPY --from=kit /out /
# Only files to copy out, nothing here is run.
USER 65534
