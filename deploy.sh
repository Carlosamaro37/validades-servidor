#!/bin/sh
# Atualiza a app no VPS (Docker Swarm, stack "validades").
# Uso, dentro da pasta do projeto no servidor:   sh deploy.sh
#
# Puxa o código, gera uma imagem nova com o nome versão-commit (o mesmo
# formato da que já está a correr) e troca a imagem do serviço. O volume
# com a base de dados e as fotos não é tocado.
set -e
cd "$(dirname "$0")"

SERVICO="${SERVICO:-validades_validades}"

git pull --ff-only
VERSAO=$(sed -n 's/.*"version": *"\([^"]*\)".*/\1/p' package.json)
TAG="validades-servidor:${VERSAO}-$(git rev-parse --short HEAD)"

echo "→ a gerar $TAG"
docker build -t "$TAG" .

echo "→ a atualizar o serviço $SERVICO"
# --no-resolve-image: a imagem só existe neste servidor, não num registo
docker service update --image "$TAG" --no-resolve-image "$SERVICO"

echo "✓ pronto: $(docker service ls --filter name="$SERVICO" --format '{{.Name}} {{.Replicas}} {{.Image}}')"
