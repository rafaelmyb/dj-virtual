#!/bin/sh
# DJ Virtual: abre o player neste Mac. Deixe esta janela aberta enquanto usa; feche para desligar.
cd "$(dirname "$0")" || exit 1
xattr -dr com.apple.quarantine . 2>/dev/null
if ! command -v python3 >/dev/null 2>&1; then
  echo "Este Mac ainda nao tem o Python 3."
  echo "Vai abrir uma janela da Apple pedindo para instalar as ferramentas. Clique em Instalar, espere terminar e abra este arquivo de novo."
  xcode-select --install 2>/dev/null
  printf "Aperte Enter para fechar. "; read x; exit 1
fi
echo "Preparando (so demora na primeira vez)..."
python3 -m pip install -q -U yt-dlp 2>/dev/null || python3 -m pip install -q -U --user yt-dlp 2>/dev/null || python3 -m pip install -q -U --user --break-system-packages yt-dlp 2>/dev/null \
  || echo "Aviso: nao consegui instalar o buscador de musicas online. O DJ abre mesmo assim com as musicas do computador."
echo "Abrindo o DJ Virtual no navegador..."
python3 dj_local.py "$@"
