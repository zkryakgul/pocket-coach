#!/usr/bin/env bash
# Syncs the animated exercise GIFs (gym moves, warm-ups and the home/hotel alternatives)
# from https://github.com/hasaneyldrm/exercises-dataset into public/gifs/.
# bird-dog and brisk-walk have no close match in the dataset and stay without a GIF.
set -euo pipefail

TMP_REPO="/tmp/exercises-dataset"
if [ ! -d "$TMP_REPO" ]; then
  git clone --depth 1 --filter=blob:none --no-checkout https://github.com/hasaneyldrm/exercises-dataset.git "$TMP_REPO"
fi

declare -A MAP=(
  ["half-kneeling-hip-flexor-stretch"]="videos/1559-2LQkNPW.gif"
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
  ["wide-grip-lat-pulldown"]="videos/0197-qdRxqCj.gif"
  ["dumbbell-split-squat"]="videos/2368-9E25EOx.gif"
  ["single-arm-dumbbell-row"]="videos/0292-C0MA9bC.gif"
  ["cable-pallof-press"]="videos/0979-9pa4H5m.gif"
  ["side-plank"]="videos/0705-RKjH6Lt.gif"
  ["incline-treadmill-walk"]="videos/3666-rjiM4L3.gif"
  # home / hotel alternatives (shared/exerciseCatalog.js)
  ["single-leg-glute-bridge"]="videos/3645-rmEukuS.gif"
  ["dumbbell-hip-thrust-floor"]="videos/1409-qKBpF7I.gif"
  ["bodyweight-squat"]="videos/1685-QChZi3x.gif"
  ["reverse-lunge"]="videos/0381-SSsBDwB.gif"
  ["push-up"]="videos/0662-I4hDWkc.gif"
  ["dumbbell-floor-press"]="videos/1298-rg59QCH.gif"
  ["dumbbell-bent-over-row"]="videos/0293-BJ0Hz5L.gif"
  ["towel-row"]="videos/3165-uTv34oq.gif"
  ["band-pull-apart"]="videos/0993-sTfvVsG.gif"
  ["prone-y-raise"]="videos/3541-PbzNu7c.gif"
)

mkdir -p public/gifs
git -C "$TMP_REPO" checkout HEAD -- "${MAP[@]}"

for slug in "${!MAP[@]}"; do
  cp "$TMP_REPO/${MAP[$slug]}" "public/gifs/${slug}.gif"
done

echo "Synced ${#MAP[@]} GIFs into public/gifs/"
