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
ELECTRON_VERSION="44.12.2"
ELECTRON_URL="https://github.com/electron/electron/releases/download/v$ELECTRON_VERSION/electron-v$ELECTRON_VERSION-linux-x64.zip"
ELECTRON_SHA256="4cd0f3ae7a1c95dde0320681628023804f56beed5b7d109c586964e267dc9936"
HEADERS_URL="https://artifacts.electronjs.org/headers/dist/v$ELECTRON_VERSION/node-v$ELECTRON_VERSION-headers.tar.gz"
HEADERS_SHA256="b2d1d714b1defae352954f1ff44c08384480686271a74268921ec480bb6f3b7f"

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

# Tor, for syncing between the user's computers with nothing in between: the Tor Project's own package
# for Ubuntu 22.04, and Ubuntu 22.04's packages of the libraries it loads, all unmodified. The same
# files DA Vibe Manager brings, checked against the signed package indexes by check-tor-debs.sh: run
# it when raising these. Raise tor for its fixes.
TOR_VERSION="0.4.9.18"
TOR_DEB="tor_0.4.9.18-1~jammy+1_amd64.deb"
TOR_URL="https://deb.torproject.org/torproject.org/pool/main/t/tor/$TOR_DEB"
TOR_SHA256="190b8bfba80c31c0aa49aa7c8cfa2c59bf34373fe9b87e4a3168108ca99f3d54"
# deb.torproject.org keeps only the current version, so the same file is also kept with a release of
# DA Vibe Manager's, tried when the first address no longer has it.
TOR_FALLBACK_URL="https://github.com/DigitalArchon/DAVibeManager/releases/download/v0.1.0b22/tor_0.4.9.18-1.jammy.1_amd64.deb"
# tor's source, which the notice names (this build of it is under the GPL-3)
TOR_SOURCE_SHA256="d40321e3b9fadd8783e2c9d1606586592f2c65184b1c6e81d1fbe3fd586cdc59"
TOR_DSC_SHA256="405ece453e67ae42354b46300f2e13ce031937b1874e8b8a9214710cae4f1cb2"
TOR_DIFF_SHA256="ff51bf760a551436e5573f0acc68e362b3d9330072d592c0b59a13396f2dcbcb"
TOR_ARCHIVE_KEY="A3C4F0F979CAA22CDBA8F512EE8CBC9E886DDD89"
UBUNTU_FILES="https://launchpad.net/ubuntu/+archive/primary/+files"
TOR_LIBRARY_DEBS=(
    "zlib1g_1.2.11.dfsg-2ubuntu9.2_amd64.deb 9dc17e51a1be2d9ed63b7b84ef0e4e29c5abe6f1bc62cb03e7181483cce8a2f2"
    "libevent-2.1-7_2.1.12-stable-1ubuntu0.3_amd64.deb 9caf67cf671fe535d3a708c50c4db6bdf701daae2973ed793a1f7c4f5d4cb5c5"
    "libssl3_3.0.2-0ubuntu1.31_amd64.deb b8ace115e360edf9e1da646a5a3c8f5fa8f721b9db613081a81634039b7a868e"
    "libsystemd0_249.11-0ubuntu3.23_amd64.deb ff02a85ba73f850cf7958d2867b34947c67a1072e2b2d1c108a8c6e23715624d"
    "liblzma5_5.2.5-2ubuntu1.2_amd64.deb a88fca7506963c443c42a578db6c35424336ae28abcdaa60c89f06d30aeb625b"
    "libzstd1_1.4.8+dfsg-3build1_amd64.deb ae7db00ce8b093e50c994518b90203544e063b4bc574836a048bb142b950b2c9"
    "libseccomp2_2.5.3-2ubuntu3~22.04.1_amd64.deb 25c63fd46d24f518f362c47c429b6918182875b0c58f7e2742aaa2d1e545bbac"
    "libcap2_2.44-1ubuntu0.22.04.3_amd64.deb c497efb7fa3cd19a7ff297d95c7c5d678063c80c9fc230c9d034a8ee02ca8446"
    "libgcrypt20_1.9.4-3ubuntu3.3_amd64.deb 8f16329a0aabf4900271a3687890721bbef307e60983acae5b92eeff12e799b3"
    "liblz4-1_1.9.3-2build2_amd64.deb ac9b54d0feb840345060c74fb687675c5e1eb2b195effafae38c5f9991041e98"
    "libgpg-error0_1.43-3_amd64.deb 1fbacdf9bd1e431cee874a697b339f6f925182bc79bba5a112b53669b33265c5"
)

# Where releases are published: the AppImage's update information names this repository's latest
# GitHub release, for AppImageUpdate, Gear Lever and AppImageLauncher. The app itself never looks.
GITHUB_OWNER="DigitalArchon"
GITHUB_REPO="notesnook-versioningsync"
