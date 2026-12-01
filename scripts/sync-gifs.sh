#!/usr/bin/env bash
# Syncs all 18 animated exercise GIFs directly from https://github.com/hasaneyldrm/exercises-dataset
set -euo pipefail

TMP_REPO="/tmp/exercises-dataset"
if [ ! -d "$TMP_REPO" ]; then
  git clone --depth 1 --filter=blob:none --no-checkout https://github.com/hasaneyldrm/exercises-dataset.git "$TMP_REPO"
fi

declare -A MAP=(
  ["half-kneeling-hip-flexor-stretch"]="videos/1604-DFGXwZr.gif"
  ["doorway-pec-stretch"]="videos/1167-3uj0Ozg.gif"
  ["wall-slide"]="videos/1365-GSDioYu.gif"
  ["glute-bridge"]="videos/3013-u0cNiij.gif"
  ["smith-machine-hip-thrust"]="videos/1409-qKBpF7I.gif"
  ["chest-supported-dumbbell-row"]="videos/0327-7vG5o25.gif"
  ["dumbbell-step-up"]="videos/0431-aXtJhlg.gif"
  ["incline-neutral-grip-dumbbell-press"]="videos/0321-PG1kcIb.gif"
  ["cable-rope-face-pull"]="videos/0233-ZfyAGhK.gif"
  ["dead-bug"]="videos/0276-iny3m5y.gif"
  ["forearm-plank"]="videos/0464-CosupLu.gif"
  ["dumbbell-romanian-deadlift"]="videos/1459-rR0LJzx.gif"
  ["wide-grip-lat-pulldown"]="videos/2330-LEprlgG.gif"
  ["dumbbell-split-squat"]="videos/0410-qx4fgX7.gif"
  ["single-arm-dumbbell-row"]="videos/0292-C0MA9bC.gif"
  ["cable-pallof-press"]="videos/0979-9pa4H5m.gif"
  ["side-plank"]="videos/0705-RKjH6Lt.gif"
  ["incline-treadmill-walk"]="videos/3666-rjiM4L3.gif"
)

mkdir -p public/gifs
git -C "$TMP_REPO" checkout HEAD -- "${MAP[@]}"

for slug in "${!MAP[@]}"; do
  cp "$TMP_REPO/${MAP[$slug]}" "public/gifs/${slug}.gif"
done

echo "Synced ${#MAP[@]} GIFs into public/gifs/"
