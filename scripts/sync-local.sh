#!/usr/bin/env bash
# Sync do Substack rodando neste computador. Uso: npm run sync
#
# Roda aqui porque o Substack bloqueia os servidores do GitHub (HTTP 403).
#   1. confere se está na main e atualiza a pasta
#   2. prepara um ambiente Python só do projeto (.venv-sync), na primeira vez
#   3. roda scripts/sync-substack.py
#   4. se entraram posts novos, testa o build, faz commit só desses arquivos e
#      dá push (o push na main dispara o deploy do site)
#
# Para rodar sozinho todos os dias: scripts/agendar-sync.sh
set -euo pipefail

# sempre a partir da raiz do repositório, não importa de onde foi chamado
cd "$(dirname "$0")/.."

# ── 1. Pasta em dia ──────────────────────────────────────────────────────────
# fora da main o push não publicaria nada
if [ "$(git branch --show-current)" != "main" ]; then
  echo "erro: o sync publica a partir da main (agora: $(git branch --show-current))." >&2
  exit 1
fi
git pull --quiet --ff-only

# ── 2. Ambiente Python ───────────────────────────────────────────────────────
VENV=".venv-sync"
STAMP="$VENV/.instalado"

if [ ! -x "$VENV/bin/python" ]; then
  echo "Criando ambiente Python em $VENV ..."
  python3 -m venv "$VENV"
fi

# instala as dependências na primeira vez e sempre que requirements-sync.txt mudar
if [ ! -f "$STAMP" ] || [ requirements-sync.txt -nt "$STAMP" ]; then
  echo "Instalando dependências ..."
  "$VENV/bin/pip" install --quiet --disable-pip-version-check -r requirements-sync.txt
  touch "$STAMP"
fi

# ── 3. Importação ────────────────────────────────────────────────────────────
# Lista de arquivos ainda não versionados em articles/ e img/, antes e depois:
# a diferença são exatamente os arquivos que o sync criou.
untracked() { git ls-files --others --exclude-standard -- articles img | sort; }

before="$(untracked)"
# -W: silencia o aviso de OpenSSL do urllib3 no Python do macOS
status=0
"$VENV/bin/python" -W "ignore:::urllib3" scripts/sync-substack.py || status=$?
# 2 = algum post falhou, mas os outros entraram: publica e avisa no fim
if [ "$status" -ne 0 ] && [ "$status" -ne 2 ]; then exit "$status"; fi
after="$(untracked)"

new_files=()
while IFS= read -r file; do
  [ -n "$file" ] && new_files+=("$file")
done < <(comm -13 <(printf '%s\n' "$before") <(printf '%s\n' "$after"))

# ── 4. Teste, commit e push ──────────────────────────────────────────────────
if [ "${#new_files[@]}" -eq 0 ]; then
  echo "Nenhum post novo: nada para enviar."
  exit "$status"
fi

echo "Arquivos novos:"
printf '  %s\n' "${new_files[@]}"

# o site precisa continuar gerando com os posts novos antes de ir para o GitHub
[ -d node_modules ] && [ ! package-lock.json -nt node_modules ] || npm ci --silent
npm run build --silent > /dev/null

# o commit leva só os arquivos do sync: outras alterações em andamento
# na pasta ficam de fora
git add -- "${new_files[@]}"
git commit --quiet -m "sync: importa novos textos do Substack" -- "${new_files[@]}"
git push --quiet
echo "Enviado. O deploy do site começa em seguida."
exit "$status"
