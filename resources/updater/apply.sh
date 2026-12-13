#!/bin/bash
# Auxiliar de actualización de OBS Companion (macOS). Lo lanza la app justo antes de cerrarse.
# Uso: apply.sh PID APP NUEVA COPIA SALUD SEGUNDOS RESULTADO VERSION_NUEVA VERSION_ACTUAL ORDEN_DE_ARRANQUE...
# 1) espera a que la app se cierre; 2) mueve la app actual a COPIA; 3) pone NUEVA en su sitio;
# 4) la arranca y espera el archivo SALUD; 5) si no llega, vuelve a la copia y la arranca.
# Los datos de usuario no se tocan: viven fuera de la app.
set -u
pid="$1"; app="$2"; new="$3"; backup="$4"; health="$5"; timeout="$6"; result="$7"; nv="$8"; ov="$9"
shift 9
launch=("$@")

say() { printf '{"ok":%s,"version":"%s","from":"%s","detail":"%s"}\n' "$1" "$nv" "$ov" "$2" > "$result"; }

for _ in $(seq 1 240); do kill -0 "$pid" 2>/dev/null || break; sleep 0.25; done
if kill -0 "$pid" 2>/dev/null; then say false "la app no se cerró"; exit 1; fi

mkdir -p "$(dirname "$backup")"
if ! mv "$app" "$backup"; then say false "no se pudo hacer la copia"; [ ${#launch[@]} -gt 0 ] && "${launch[@]}" & exit 1; fi
if ! mv "$new" "$app"; then
  rm -rf "$app"; mv "$backup" "$app"
  say false "no se pudo colocar la versión nueva"
  [ ${#launch[@]} -gt 0 ] && "${launch[@]}" &
  exit 1
fi

rm -f "$health"
[ ${#launch[@]} -gt 0 ] && "${launch[@]}" &
steps=$((timeout * 4))
for _ in $(seq 1 "$steps"); do
  if [ -f "$health" ]; then say true ""; exit 0; fi
  sleep 0.25
done

# No ha dado señales de vida: vuelta atrás.
pkill -f -- "$app/" 2>/dev/null
sleep 1
rm -rf "$app"
mv "$backup" "$app"
say false "la versión nueva no arrancó"
[ ${#launch[@]} -gt 0 ] && "${launch[@]}" &
exit 2
