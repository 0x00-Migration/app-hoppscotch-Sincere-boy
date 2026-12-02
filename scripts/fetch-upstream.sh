#!/bin/sh
set -eu

root=$(CDPATH='' cd -- "$(dirname -- "$0")/.." && pwd)
checkout="$root/.upstream/hoppscotch"
upstream_commit=f690151d3f262c97305f87ddf141c6c39699b21e
upstream_archive="https://api.github.com/repos/hoppscotch/hoppscotch/tarball/$upstream_commit"

if [ ! -e "$checkout" ]; then
  mkdir -p "$root/.upstream"
  staging=$(mktemp -d "$root/.upstream/hoppscotch.XXXXXX")
  trap 'rm -rf "$staging"' EXIT HUP INT TERM
  if ! curl --fail --silent --show-error --location "$upstream_archive" -o "$staging/source.tgz"; then
    gh api "repos/hoppscotch/hoppscotch/tarball/$upstream_commit" > "$staging/source.tgz"
  fi
  mkdir "$staging/source"
  tar -xzf "$staging/source.tgz" --strip-components 1 -C "$staging/source"
  printf '%s\n' "$upstream_commit" > "$staging/source/.upstream-revision"
  mv "$staging/source" "$checkout"
  rm -rf "$staging"
  trap - EXIT HUP INT TERM
fi

if [ ! -f "$checkout/.upstream-revision" ] ||
   [ "$(cat "$checkout/.upstream-revision")" != "$upstream_commit" ]; then
  printf '%s\n' "Expected Hoppscotch 2026.11.1 ($upstream_commit) in $checkout." >&2
  exit 1
fi

printf '%s\n' "$checkout"
