#!/usr/bin/env bash
# Deploy exactly the revision on GitHub main to both Compose projects.
set -euo pipefail
revision=$(git rev-parse main)
[[ $(git ls-remote origin refs/heads/main | cut -f1) == "$revision" ]] || {
    echo 'Local and remote main differ.' >&2
    exit 1
}
release=$(ssh server 'mkdir -p ~/Serving/releases && mktemp -d ~/Serving/releases/viewer.XXXXXXXX')
[[ "$release" =~ ^/home/jindris/Serving/releases/viewer\.[a-zA-Z0-9]+$ ]]
# shellcheck disable=SC2029  # Expand the validated release path here.
git archive "$revision" app Dockerfile pyproject.toml uv.lock package.json package-lock.json tsconfig.json compose.yaml .dockerignore |
    ssh server "tar -xf - -C '$release'"
ssh server bash -se -- "$release" "$revision" <<'REMOTE'
set -euo pipefail
release=$1
revision=$2
cd "$release"
image="concepts-viewer:$revision"
docker build --label "org.opencontainers.image.revision=$revision" -t "$image" .
for name in concepts-viewer notes-viewer; do
    live="$HOME/Serving/$name"
    docker tag "$(docker inspect -f '{{.Image}}' "$name")" "$name:previous"
    mkdir -p "$release/backup/$name"
    cp -a "$live/data" "$release/backup/$name/"
    # Keep manual Compose rebuilds in sync with this release.
    cp -a app Dockerfile pyproject.toml uv.lock package.json package-lock.json tsconfig.json .dockerignore "$live/"
done
cp compose.yaml "$HOME/Serving/concepts-viewer/"
docker tag "$image" concepts-viewer-viewer
docker tag "$image" notes-viewer
cd "$HOME/Serving/concepts-viewer"
docker compose up -d --no-build --wait --wait-timeout 300 viewer
cd "$HOME/server-config"
docker compose up -d --no-build --no-deps --wait --wait-timeout 120 notes
for name in concepts-viewer notes-viewer; do
    test "$(docker inspect -f '{{.Image}}' "$name")" = "$(docker image inspect -f '{{.Id}}' "$image")"
done
echo "Deployed $revision. Pre-deploy copies: $release/backup"
REMOTE
