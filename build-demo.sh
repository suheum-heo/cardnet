#!/bin/sh
set -eu
npm run build
mkdir -p site
cp public/ui.* public/*.woff2 demo.js site/
sed 's|<script src="/ui.js"></script>|<script src="./wasm_exec.js"></script><script src="./demo.js"></script>|;s|href="/ui.css"|href="./ui.css"|;s|id="root"></div>|id="root">Starting the browser simulator…</div>|' index.html >site/index.html
GOOS=js GOARCH=wasm go build -trimpath -ldflags="-s -w" -o site/cardnet.wasm domain.go demo_wasm.go
cp "$(go env GOROOT)/lib/wasm/wasm_exec.js" site/
cp "$(go env GOROOT)/LICENSE" site/GO-LICENSE
