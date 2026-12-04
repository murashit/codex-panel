#!/bin/sh
# Run from the built checkout before reloading the target vault.
set -eu
for file in main.js manifest.json styles.css; do
  cmp "$file" "${1:?Pass the loaded vault plugin directory}/$file"
done
