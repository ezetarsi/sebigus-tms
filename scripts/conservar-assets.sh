#!/usr/bin/env bash
# Conserva en la versión nueva los /assets (archivos con hash) de la versión que está en uso, para que las pestañas
# abiertas desde antes del deploy no queden en blanco al cambiar de sección: siguen pidiendo los de su versión.
# Lo corre scripts/deploy.sh en el servidor (como root), con la versión nueva ya extraída y antes de cambiar:
#
#   conservar-assets.sh <app en uso> <app nueva> [días: 7]
#
# - <app nueva>/ASSETS: la lista de los assets propios de la versión nueva (se anota acá, antes de sumarle nada).
# - Los propios de la versión en uso (su ASSETS; si no tiene, por ser de antes de esto, todos) se copian SIEMPRE, con
#   la fecha de hoy: los días se cuentan desde que dejan de estar en uso, no desde que se compilaron (tar conserva la
#   fecha de la compilación, y una versión estable de hace un mes perdía todos sus archivos).
# - Los que la versión en uso ya traía heredados de antes se copian sólo si se heredaron hace menos de [días].
set -euo pipefail
VIEJA="${1:?Uso: conservar-assets.sh <app en uso> <app nueva> [días]}"
NUEVA="${2:?Uso: conservar-assets.sh <app en uso> <app nueva> [días]}"
DIAS="${3:-7}"
case "$DIAS" in '' | *[!0-9]*) echo "✖ Los días tienen que ser un número." >&2; exit 2 ;; esac
A_NUEVA="$NUEVA/dist/assets"
A_VIEJA="$VIEJA/dist/assets"
[ -d "$A_NUEVA" ] || { echo "✖ No está $A_NUEVA." >&2; exit 1; }
find "$A_NUEVA" -maxdepth 1 -type f -printf '%f\n' | LC_ALL=C sort >"$NUEVA/ASSETS"
[ -d "$A_VIEJA" ] || exit 0

PROPIOS=0
HEREDADOS=0
while IFS= read -r -d '' f; do
  n="${f##*/}"
  [ -e "$A_NUEVA/$n" ] && continue
  if [ ! -f "$VIEJA/ASSETS" ] || grep -qxF -- "$n" "$VIEJA/ASSETS"; then
    cp -- "$f" "$A_NUEVA/$n" # sin -p: la fecha pasa a ser la de hoy
    PROPIOS=$((PROPIOS + 1))
  elif [ -n "$(find "$f" -maxdepth 0 -mtime "-$DIAS")" ]; then
    cp -p -- "$f" "$A_NUEVA/$n" # conserva la fecha en que se heredó
    HEREDADOS=$((HEREDADOS + 1))
  fi
done < <(find "$A_VIEJA" -maxdepth 1 -type f -print0)
echo "  pestañas abiertas: se conservan $PROPIOS archivos de la versión anterior y $HEREDADOS de las de antes (menos de $DIAS días)"
