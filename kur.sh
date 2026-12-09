#!/usr/bin/env bash
# Not Al — tek komutla kurulum: bağımlılıklar + Rust (/opt/rust) + derleme + .deb kurulumu
set -euo pipefail
cd "$(dirname "$0")"

echo "==> Sistem paketleri"
sudo apt-get update
sudo apt-get install -y libwebkit2gtk-4.1-dev libxdo-dev librsvg2-dev libssl-dev build-essential curl wget file

# Tauri CLI 2 için Node.js >= 18 gerekir; dağıtımın apt sürümü (ör. Ubuntu 22.04: 12) çok eski.
node_major=$(node -p 'process.versions.node.split(".")[0]' 2>/dev/null || echo 0)
if ! command -v npm >/dev/null || [ "$node_major" -lt 18 ]; then
  echo "==> Node.js 20 LTS kuruluyor (NodeSource)"
  curl -fsSL https://deb.nodesource.com/setup_20.x | sudo -E bash -
  sudo apt-get install -y nodejs
fi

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
# Klasörde eski derlemeler de olabilir: yalnız en yeni sürüm kurulur.
deb=$(ls ./src-tauri/target/release/bundle/deb/*.deb | sort -V | tail -1)
echo "    $deb"
sudo apt-get install -y "$deb"

echo
echo "Bitti. Uygulama menüsünde 'Not Al' olarak var; ya da terminalden: not-al"
