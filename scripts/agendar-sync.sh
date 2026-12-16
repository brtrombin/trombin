#!/usr/bin/env bash
# Agenda o sync do Substack neste Mac.
#
#   bash scripts/agendar-sync.sh            instala (ou reinstala) o agendamento
#   bash scripts/agendar-sync.sh remover    desfaz tudo
#
# Roda às 8h12, 13h12 e 19h12 e ao entrar na conta. Se o Mac estava dormindo
# na hora marcada, roda quando ele acorda.
#
# Trabalha numa cópia própria do repositório, fora da pasta de trabalho: nada
# que esteja sendo editado aqui é tocado. A cada execução essa cópia volta a ser
# igual à main do GitHub, então uma falha no meio do caminho se resolve sozinha
# na vez seguinte.
#
# Registro: ~/Library/Logs/trombin-sync.log (e um aviso na tela se falhar)
set -euo pipefail

NOME="br.com.trombin.sync"
PLIST="$HOME/Library/LaunchAgents/$NOME.plist"
COPIA="$HOME/Library/Application Support/trombin-sync"
LOG="$HOME/Library/Logs/trombin-sync.log"

# ── Modo "rodar": é o que o agendamento chama ────────────────────────────────
if [ "${1:-}" = "rodar" ]; then
  avisar() {
    osascript -e 'display notification "Veja ~/Library/Logs/trombin-sync.log" with title "O sync do Substack falhou"' || true
  }
  trap avisar ERR
  echo "── $(date '+%d/%m/%Y %H:%M') ──"
  cd "$COPIA/site"
  # logo depois de acordar a rede pode demorar: tenta por até 2 minutos
  for _ in 1 2 3 4 5 6 7 8; do
    git fetch --quiet origin main && break
    sleep 15
  done
  git checkout --quiet main
  git reset --quiet --hard origin/main
  git clean --quiet -fd articles img
  bash scripts/sync-local.sh
  exit 0
fi

# ── Remover ──────────────────────────────────────────────────────────────────
launchctl bootout "gui/$(id -u)/$NOME" 2>/dev/null || true
if [ "${1:-}" = "remover" ]; then
  rm -f "$PLIST"
  rm -rf "$COPIA"
  echo "Agendamento removido."
  exit 0
fi

# ── Instalar ─────────────────────────────────────────────────────────────────
REPO="$(git -C "$(dirname "$0")/.." remote get-url origin)"
mkdir -p "$COPIA" "$(dirname "$PLIST")" "$(dirname "$LOG")"
[ -d "$COPIA/site/.git" ] || git clone --quiet --depth 20 --branch main "$REPO" "$COPIA/site"
# o script chamado fica fora do clone: assim o reset da cópia não mexe no
# arquivo que está sendo executado
cp "$0" "$COPIA/agendar-sync.sh"

# o launchd começa com um PATH mínimo: informa onde estão node, python e git
CAMINHO="$(for c in node python3 git gh; do dirname "$(command -v $c || echo /usr/bin/x)"; done | awk '!v[$0]++' | paste -sd: -):/usr/bin:/bin:/usr/sbin:/sbin"

cat > "$PLIST" <<XML
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>$NOME</string>
  <key>ProgramArguments</key>
  <array><string>/bin/bash</string><string>$COPIA/agendar-sync.sh</string><string>rodar</string></array>
  <key>EnvironmentVariables</key><dict><key>PATH</key><string>$CAMINHO</string></dict>
  <key>RunAtLoad</key><true/>
  <key>StartCalendarInterval</key>
  <array>
    <dict><key>Hour</key><integer>8</integer><key>Minute</key><integer>12</integer></dict>
    <dict><key>Hour</key><integer>13</integer><key>Minute</key><integer>12</integer></dict>
    <dict><key>Hour</key><integer>19</integer><key>Minute</key><integer>12</integer></dict>
  </array>
  <key>StandardOutPath</key><string>$LOG</string>
  <key>StandardErrorPath</key><string>$LOG</string>
</dict>
</plist>
XML
plutil -lint -s "$PLIST"
launchctl bootstrap "gui/$(id -u)" "$PLIST"
echo "Agendado: 8h12, 13h12 e 19h12. A primeira execução começou agora."
echo "Registro em $LOG"
