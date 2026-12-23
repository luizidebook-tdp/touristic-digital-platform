FROM golang:1.26.12-bookworm@sha256:3b99e9aac875be108f84977411858dff8155b1ee26f154a4c025139f7b3353ff AS gosu-builder

ARG GOSU_VERSION=1.19
ARG GOSU_RELEASE_COMMIT=6456aaa0f3c854d199d0f037f068eb97515b7513
RUN set -eux; \
    git clone --depth 1 --branch "${GOSU_VERSION}" https://github.com/tianon/gosu.git /src/gosu; \
    test "$(git -C /src/gosu rev-parse HEAD)" = "${GOSU_RELEASE_COMMIT}"; \
    cd /src/gosu; \
    CGO_ENABLED=0 go build -trimpath -ldflags="-s -w" -o /out/gosu .; \
    /out/gosu --version; \
    /out/gosu nobody true

FROM mysql:8.4@sha256:539c92df902f18a8128404ed8f13ed30a5fb12ae6b0849187aafaa0e278cf7c0

# The upstream MySQL image currently ships gosu 1.19 compiled with Go 1.24.6.
# Rebuild the same pinned gosu source with a patched Go toolchain, update the
# fixable OpenSSL/libevent/libxml2/pcre2 packages, and remove mysql-shell because this staging server
# never invokes it. This preserves the official entrypoint/root-to-mysql drop
# while reducing packages that are not part of the staging runtime contract.
COPY --from=gosu-builder /out/gosu /usr/local/bin/gosu
RUN set -eux; \
    chmod 0755 /usr/local/bin/gosu; \
    gosu --version; \
    gosu nobody true; \
    microdnf remove -y mysql-shell; \
    microdnf update -y openssl openssl-libs libevent curl libcurl libxml2 pcre2 libbrotli krb5-libs libblkid libmount libsmartcols libuuid sqlite-libs libzstd zstd glibc glibc-common glibc-minimal-langpack shadow-utils; \
    shadow_evr=$(rpm -q --qf '%{EPOCHNUM}:%{VERSION}-%{RELEASE}' shadow-utils); \
    shadow_ok=$(rpm --eval "%[v\"$shadow_evr\" >= v\"2:4.9-17.el9_9.1\"]"); \
    test "$shadow_ok" = 1; \
    microdnf clean all

COPY tooling/render/mysql-staging/morro-memory.cnf /etc/mysql/conf.d/99-morro-memory.cnf
RUN mysqld --verbose --help >/dev/null

COPY tooling/render/mysql-staging/01-init-databases.sh /docker-entrypoint-initdb.d/01-init-databases.sh
COPY tooling/render/mysql-staging/backup-restore-drill.sh /usr/local/bin/morro-mysql-backup-restore-drill
RUN chmod 0555 /docker-entrypoint-initdb.d/01-init-databases.sh /usr/local/bin/morro-mysql-backup-restore-drill
