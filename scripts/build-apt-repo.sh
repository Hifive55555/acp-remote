#!/usr/bin/env bash
# Build a single-version, single-architecture APT repository tarball for a
# Linux .deb produced by electron-builder, then sign its metadata.
#
# The tarball contains:
#   dists/<suite>/{InRelease,Release,Release.gpg}
#   dists/<suite>/main/binary-amd64/{Packages,Packages.gz}
#   pool/main/<initial>/<package>/<package>.deb
#
# Required environment:
#   GNUPGHOME       keyring containing the release signing key and its passphrase
#   GPG_PASSPHRASE  passphrase for the signing subkey
#
# Usage:
#   scripts/build-apt-repo.sh --suite beta --deb path/to/package.deb \
#     --output dist/acp-remote-apt-beta.tar.gz
set -euo pipefail

suite=""
deb=""
output=""

usage() {
  cat >&2 <<'USAGE'
Usage: scripts/build-apt-repo.sh --suite <stable|beta> --deb <package.deb> --output <repo.tar.gz>

Environment: GNUPGHOME, GPG_PASSPHRASE
USAGE
  exit "${1:-2}"
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --suite)
      suite="${2:-}"
      shift 2
      ;;
    --deb)
      deb="${2:-}"
      shift 2
      ;;
    --output)
      output="${2:-}"
      shift 2
      ;;
    -h|--help)
      usage 0
      ;;
    *)
      echo "Unknown option: $1" >&2
      usage
      ;;
  esac
done

if [[ "$suite" != "stable" && "$suite" != "beta" ]]; then
  echo "--suite must be stable or beta" >&2
  usage
fi
if [[ -z "$deb" || ! -f "$deb" ]]; then
  echo "--deb must point to an existing .deb file" >&2
  usage
fi
if [[ -z "$output" ]]; then
  echo "--output is required" >&2
  usage
fi
if [[ -z "${GNUPGHOME:-}" || -z "${GPG_PASSPHRASE:-}" ]]; then
  echo "GNUPGHOME and GPG_PASSPHRASE must be set" >&2
  exit 1
fi
for command in dpkg-deb dpkg-scanpackages apt-ftparchive gpg tar gzip; do
  if ! command -v "$command" >/dev/null 2>&1; then
    echo "Missing required command: $command" >&2
    exit 1
  fi
done

package="$(dpkg-deb -f "$deb" Package)"
version="$(dpkg-deb -f "$deb" Version)"
arch="$(dpkg-deb -f "$deb" Architecture)"
if [[ -z "$package" || -z "$version" || -z "$arch" ]]; then
  echo "Could not read Package/Version/Architecture from $deb" >&2
  exit 1
fi
if [[ "$arch" != "amd64" ]]; then
  echo "Unsupported package architecture: $arch (expected amd64)" >&2
  exit 1
fi
initial="${package:0:1}"

work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
repo="$work/repo"
mkdir -p "$repo/dists/$suite/main/binary-$arch" "$repo/pool/main/$initial/$package"
# dpkg-scanpackages discovers packages by their Debian filename convention
# (<package>_<version>_<arch>.deb); electron-builder's artifact name does not
# follow it, so store a canonically named copy in the pool.
canonical_deb="${package}_${version}_${arch}.deb"
cp "$deb" "$repo/pool/main/$initial/$package/$canonical_deb"

pushd "$repo" >/dev/null
dpkg-scanpackages --arch "$arch" pool > "dists/$suite/main/binary-$arch/Packages"
gzip -9c "dists/$suite/main/binary-$arch/Packages" > "dists/$suite/main/binary-$arch/Packages.gz"

# Write Release outside the repository first: apt-ftparchive would otherwise
# include an empty/old Release file in its own checksum list.
release_tmp="$work/Release"
apt-ftparchive \
  -o "APT::FTPArchive::Release::Origin=ACP Remote" \
  -o "APT::FTPArchive::Release::Label=ACP Remote" \
  -o "APT::FTPArchive::Release::Suite=$suite" \
  -o "APT::FTPArchive::Release::Codename=$suite" \
  -o "APT::FTPArchive::Release::Architectures=$arch" \
  -o "APT::FTPArchive::Release::Components=main" \
  -o "APT::FTPArchive::Release::Description=ACP Remote desktop application" \
  release "dists/$suite" > "$release_tmp"
mv "$release_tmp" "dists/$suite/Release"

sign() {
  gpg --batch --yes --pinentry-mode loopback --passphrase-fd 3 "$@" 3<<<"$GPG_PASSPHRASE"
}
sign --clearsign --output "dists/$suite/InRelease" "dists/$suite/Release"
sign --armor --detach-sign --output "dists/$suite/Release.gpg" "dists/$suite/Release"
gpg --batch --verify "dists/$suite/InRelease" >/dev/null
gpg --batch --verify "dists/$suite/Release.gpg" "dists/$suite/Release" >/dev/null

popd >/dev/null
mkdir -p "$(dirname "$output")"
tar --create --gzip --file "$output" -C "$repo" dists pool
chmod 0644 "$output"

echo "APT repository ready: $output (suite=$suite, package=$package, arch=$arch)"
