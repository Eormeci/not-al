#!/usr/bin/env bash
# Not Al — tek komutla kurulum: bağımlılıklar + Rust (/opt/rust) + derleme + .deb kurulumu
set -euo pipefail
cd "$(dirname "$0")"

echo "==> Sistem paketleri"
sudo apt-get install -y libwebkit2gtk-4.1-dev libxdo-dev librsvg2-dev libssl-dev build-essential curl wget file

if [ ! -x /opt/rust/bin/cargo ]; then
  echo "==> Rust /opt/rust içine kuruluyor"
  curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs \
    | sudo env RUSTUP_HOME=/opt/rust CARGO_HOME=/opt/rust sh -s -- -y --no-modify-path --profile minimal
  echo 'export RUSTUP_HOME=/opt/rust; export PATH=/opt/rust/bin:$PATH' | sudo tee /etc/profile.d/rust.sh >/dev/null
fi
export RUSTUP_HOME=/opt/rust PATH=/opt/rust/bin:$PATH

echo "==> Derleniyor (ilk seferde birkaç dakika sürer)"
npm install --silent
npx tauri build --bundles deb

echo "==> Kuruluyor"
sudo apt-get install -y ./src-tauri/target/release/bundle/deb/*.deb

echo
echo "Bitti. Uygulama menüsünde 'Not Al' olarak var; ya da terminalden: not-al"
