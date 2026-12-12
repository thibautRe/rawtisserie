# Postgres with pgvector (photo embeddings for search by description, roadmap 8.16),
# built on the same Alpine image as before rather than pgvector's Debian ones: the
# database's text indexes were built with musl's collation, which glibc's would reorder.
FROM docker.io/library/postgres:18-alpine
# v0.8.7 (1.0.0 doesn't build with musl on aarch64; fixed after it). OPTFLAGS empty:
# portable code (no -march=native), whatever machine builds it.
ARG PGVECTOR_COMMIT=f37c13f68b57d2c3472b2214fbcff699d6d34876
RUN apk add --no-cache --virtual .build git build-base clang21 llvm21 \
  && git clone --quiet https://github.com/pgvector/pgvector /tmp/pgvector \
  && cd /tmp/pgvector \
  && git checkout --quiet "$PGVECTOR_COMMIT" \
  && make OPTFLAGS="" \
  && make install \
  && cd / && rm -rf /tmp/pgvector \
  && apk del .build
