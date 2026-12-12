#!/bin/sh
set -eu
for file in main.js manifest.json styles.css; do
  cmp "$file" "${1:?Pass the loaded vault plugin directory}/$file"
done
