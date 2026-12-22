# Everything the AppImage build downloads, pinned; npm packages are pinned by the lockfiles'
# integrity hashes. Change these deliberately: a new value means a different AppImage.
# (Sourced by build-appimage.sh on the host and build.sh in the container.)
# Versions are picked at least two weeks old.

# Ubuntu 22.04 (jammy-20261114.1), as upstream's own release builds use. Its glibc (2.35) is the
# newest the compiled database driver can ask for, so the AppImage runs on anything as new.
BASE_IMAGE="docker.io/library/ubuntu:22.04@sha256:b000e69a50ff940390233025e7a337fb8469b509e2334fa4d018ac30f3e18cdb"
# build tools come from the Ubuntu archive as it was at this moment
APT_SNAPSHOT="20261208T000000Z"

# Node.js 22, the version upstream's CI uses; hash from SHASUMS256.txt
NODE_URL="https://nodejs.org/dist/v22.23.4/node-v22.23.4-linux-x64.tar.xz"
NODE_SHA256="1805bcd35e6815559bd2eb97db438d3fdb0eb3a5e6a977b7c1badca76337e9ce"

# Yarn 1, which apps/desktop/scripts/build.mjs calls; checked against npm's published integrity
YARN_URL="https://registry.npmjs.org/yarn/-/yarn-1.22.22.tgz"
YARN_SHA256="c17d3797fb9a9115bf375e31bfd30058cac6bc9c3b8807a3d8cb2094794b51ca"

# Electron, and the headers the database driver is compiled against. The build stops if this isn't
# the version in apps/desktop/package-lock.json. The zip's hash is the one in Electron's
# SHASUMS256.txt and in its npm package (checksums.json).
ELECTRON_VERSION="37.10.3"
ELECTRON_URL="https://github.com/electron/electron/releases/download/v$ELECTRON_VERSION/electron-v$ELECTRON_VERSION-linux-x64.zip"
ELECTRON_SHA256="c0b4edd6bd9858cda4cf7ab299e69a2d3ecd2e5fcca78507bc0851ba35614660"
HEADERS_URL="https://artifacts.electronjs.org/headers/dist/v$ELECTRON_VERSION/node-v$ELECTRON_VERSION-headers.tar.gz"
HEADERS_SHA256="3f34387a7a3c5d40afaa9968e0899dd5ad0a0ca9ef1d7ce198ea990bea85f2d4"

# The two default themes. Upstream's build fetches them from the main branch, whatever that holds
# on the day (packages/theme/scripts/prebuild.mjs); here they come from one commit.
THEMES_COMMIT="ec0b47e6a374356f5e49e905f7a948a609839de0"
THEMES_URL="https://raw.githubusercontent.com/streetwriters/notesnook-themes/$THEMES_COMMIT/themes"
THEMES_SHA256="bf657d0478cad5902c1d5d202e0f5583a9d872f4f870743c36b594b2de217a50  default-light/v1/theme.json
1c74756ccbcb4d1a7b151019b3646b7afbc0183cb58842bd4cab04ccf0c6dd8d  default-light/v1/code-block.css
ca3f5700fbdf1817ef220ce42e2926050096706924024bcf295beccac4466b94  default-dark/v1/theme.json
95102ca21583ba3dba1ee81e1201c8bc2390be85939ccc3758057be96fefc019  default-dark/v1/code-block.css"

# AppImage type 2 runtime, static (no libfuse2 needed on the host)
RUNTIME_URL="https://github.com/AppImage/type2-runtime/releases/download/20251108/runtime-x86_64"
RUNTIME_SHA256="2fca8b443c92510f1483a883f60061ad09b46b978b2631c807cd873a47ec260d"

# Where releases are published: the AppImage's update information names this repository's latest
# GitHub release, for AppImageUpdate, Gear Lever and AppImageLauncher. The app itself never looks.
GITHUB_OWNER="DigitalArchon"
GITHUB_REPO="notesnook-versioningsync"
