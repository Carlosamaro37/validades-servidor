# Controlo de Validades — servidor

Aplicação alojada no seu VPS. Lê os relatórios em PDF da app de conferência,
guarda os lotes numa base de dados, deixa anexar uma foto a cada produto e
marcar o que já foi vendido.

Ao contrário da versão local, os dados não vivem no telemóvel: pode abrir de
qualquer aparelho, não se perdem se o telefone desaparecer, e a cópia de
segurança é um ficheiro só.

## Como funciona

```
Albarán do fornecedor (PDF)
        ↓   app de conferência
Relatório de conferência (PDF)
        ↓   esta app, no telemóvel: lê o PDF e envia as linhas
API  →  SQLite + pasta de fotos, no VPS
```

O PDF é lido **no telemóvel** e o que sobe para o servidor são as linhas já em
JSON. Assim o servidor fica simples e o leitor é o mesmo que já estava testado.

## Pôr a andar

```bash
cp .env.example .env
openssl rand -hex 32          # põe o resultado em SEGREDO
nano .env                     # escolhe a SENHA do primeiro admin
docker compose up -d --build
```

No `docker-compose.yml` troque o domínio e confirme o nome do seu resolvedor
de certificados — no `pages.yml` deste projeto está `letsencrypt`, mas no seu
SetupOrion pode chamar-se outra coisa. Confirme também que a rede externa se
chama mesmo `traefik`:

```bash
docker network ls | grep traefik
```

Depois abra o endereço no telemóvel e instale no ecrã principal, como fez com
as outras.

## Base de produtos

Cada PLU que chega num albarán fica registado sozinho na tabela `produtos`.
A foto, a categoria e os EAN ficam nesse PLU: quando o mesmo PLU volta num
albarán novo, já vem com tudo.

A tela **Productos** (botão no fundo da lista, para todos) mostra a base, com
pesquisa por nome, PLU ou EAN e filtros: sem foto, sem EAN, sem categoria e
criados à mão. Em cada produto pode pôr-se a foto, a categoria e vincular EAN
(o leitor do PDA escreve direto no campo). O administrador pode desvincular EAN
e **eliminar um produto** cadastrado errado (sai também da lista; se o PLU voltar
num albarán, regista-se de novo).

**Produtos criados à mão** (botão +, sem PLU) ficam com um código interno.
Para que se juntem ao que vier nos albaranes:
- ao criar pelo +, escreve-se o PLU da etiqueta: se esse PLU já veio num albarán, usa-se esse produto; senão nasce já com ele; ou
- depois, qualquer utilizador abre o produto em **Productos** e vincula-o ao PLU:
  a foto, os EAN, a categoria e os lotes passam para esse PLU.

## Rever o albarán antes de importar

Ao abrir o PDF, nada é gravado logo: o app mostra todos os produtos do
albarán para rever. Cada linha tem **Quitar** (e **Incluir** para voltar
atrás), há uma pesquisa dentro do albarán e os que já estão na lista com a
mesma validade aparecem marcados. Quando há produtos sem validade, aparece o
filtro **Sin caducidad** e um botão para tirar (ou voltar a incluir) todos
eles de uma vez. A **categoria** escolhe-se aqui também: para o albarán inteiro
(um seletor no topo) ou item a item; vem preenchida com a que o produto já tem
na base. Só **Incluir en la lista** grava. O que se
tira (por exemplo, carne que se vende logo) não entra na lista nem na base de
produtos, mas fica no histórico do albarán.

## Sem repetidos na lista

O mesmo produto (mesmo PLU, ou EAN do mesmo produto) com a **mesma validade**
só aparece uma vez na lista. Ao importar um albarán, o que já está na lista
com essa validade é ignorado (o resultado diz quantos); no botão +, o app
avisa e não adiciona. O lote, as quantidades e o comentário não contam.
Só se compara com o que ainda está na lista: o que já foi vendido não bloqueia.

Cada albarán guarda todas as suas linhas, também as ignoradas. Assim, ao
**apagar um albarán** (por exemplo, erro de conferência), um item que também
veio noutro albarán **não some**: passa para esse outro, com o estado, a
categoria e o comentário. Só sai da lista o que não veio em mais nenhum.

## Comentários

Cada item da lista pode ter um comentário (botão **Comentar** no cartão), só
para controlo interno: qualquer utilizador escreve, troca ou apaga, e fica
quem escreveu e quando. Não muda a validade, a ordem nem a regra de repetidos;
entra só na pesquisa e aparece também no histórico de vendidos.

## Mudar a validade

Se a data do albarán estiver errada, qualquer utilizador toca na **data** do
cartão (tem um lápis) e escolhe outra, ou marca «Sem validade». No cartão fica
registado, pequeno e em cinza, a data original, quem mudou e quando. Voltar à
data original apaga esse registo. A regra de repetidos continua a valer: se o
mesmo produto já está na lista com a nova data, a mudança não é aceite. Se o
albarán do item for apagado e o item passar para outro, a data corrigida fica.

## Desconto 25 % / 50 %

Cada cartão tem os botões **25%** e **50%**: marcam que o produto está com
desconto e mudam a cor do cartão (25 % rosa, 50 % vermelho). Tocar de novo no
botão marcado tira o desconto. Qualquer utilizador marca; fica quem e quando
(pequeno, em cinza). É só visual: não muda a validade, a ordem nem as regras.

## Fotos do Open Food Facts

O [Open Food Facts](https://world.openfoodfacts.org) é uma base pública de
produtos: pelo **EAN** dá nome, marca e foto. Serve sobretudo para produtos de
marca (os frescos e os de marca própria quase nunca lá estão).

- No **+**, ao ler um código: se o produto é novo, o nome vem sugerido; se não
  tem foto, aparece a do Open Food Facts e fica guardada com o produto (com
  **No usar** para recusar).
- Em **Productos**, no painel **Editar** de um produto com EAN e sem foto:
  **Buscar foto en Open Food Facts**.
- O administrador tem **Buscar fotos en Open Food Facts** para todos os
  produtos com EAN e sem foto de uma vez (aos poucos, para não sobrecarregar o
  serviço; um produto sem resultado só se volta a tentar passadas 24 h).

A foto é copiada para o servidor, como as tiradas com o telemóvel, e fica com o
crédito "Open Food Facts" (licença CC BY-SA). Ao Open Food Facts só se envia o
EAN. O servidor precisa de acesso à internet para isto; sem ele, o resto do app
funciona igual.

## Categorias

Cada albarán traz refrigerados e secos misturados, e o relatório não diz qual
é qual. A categoria fica no **produto** (PLU): classificado uma vez, chega já
separado em todos os albaranes seguintes.

- Na lista, abas no topo: Todas · cada categoria · Sin categoría. Os
  contadores (vencidos, hoje, 7 dias) contam só a aba escolhida.
- Cada cartão tem a etiqueta da categoria; tocar nela muda-a.
- Depois de importar, ou pelo aviso na lista, a tela **Clasificar** mostra só
  os produtos sem categoria: um toque por produto, ou todos os que faltam de
  uma vez.
- O administrador cria, renomeia, muda a cor e apaga categorias em **Cuenta**.
  Começa com Refrigerados e Seco.

## Atualizar no VPS

No servidor a app corre em Docker Swarm, como a stack `validades` (serviço
`validades_validades`), atrás do Traefik da stack `traefik`. Por isso o
`docker compose up` deste repositório **não** serve para atualizar: criaria
um segundo container fora da stack. Use:

```bash
cd validades-servidor && sh deploy.sh
```

O script faz `git pull`, gera a imagem `validades-servidor:<versão>-<commit>` e
troca a imagem do serviço com `docker service update`. A base de dados e as
fotos ficam no volume da stack e não são tocadas.

## A autenticação

Cada pessoa entra com o seu utilizador e palavra-passe. Há dois papéis:

| Papel | Ver e marcar vendidos | Histórico de vendidos | Importar relatórios | Apagar relatórios | Gerir utilizadores |
|---|---|---|---|---|---|
| Administrador | sim | sim | sim | sim | sim |
| Estoquista | sim | não | não | não | não |

**Primeiro arranque:** se a base não tiver utilizadores, o servidor cria o
administrador `admin` (ou o nome em `ADMIN`) com a palavra-passe de `SENHA`.
Daí em diante as contas gerem-se no botão **Conta** da app, e a `SENHA`
do `.env` deixa de ser usada. Mude logo a palavra-passe do `admin` na app.

Qualquer utilizador troca a própria senha em **Conta**, dando a senha atual.
As outras sessões dessa conta caem; a do aparelho onde trocou continua.

As palavras-passe guardam-se com `scrypt` e sal, nunca em texto simples. Ao
entrar recebe um cookie assinado que dura 60 dias. O servidor relê o
utilizador a cada pedido, por isso apagar uma conta, mudar-lhe o papel ou a
palavra-passe tem efeito imediato nas sessões abertas. Tem de ficar sempre
pelo menos um administrador, e ninguém se pode apagar a si próprio.

Depois de 10 tentativas falhadas do mesmo IP (ou 30 na mesma conta, vindas de
qualquer IP) o login fica bloqueado durante 15 minutos. A contagem é guardada em
memória: reiniciar o servidor apaga-a.

As restrições aplicam-se no servidor (`403` para quem não é administrador);
esconder os botões na interface é só conveniência.

## A base de dados

Três tabelas em SQLite, no volume `validades-dados`:

| Tabela | O que guarda |
|---|---|
| `produtos` | um por PLU: nome e foto. A foto é do produto, não do lote |
| `lotes` | cada linha de cada albarán: validade, caixas, unidades, estado |
| `relatorios` | que relatórios já importou |

Em SQLite os `NULL` não colidem em restrições `UNIQUE`, por isso os lotes têm
uma coluna `chave` explícita (`albarán|PLU|lote`, com `''` no que faltar). Sem
isso, os produtos que vêm sem lote duplicariam a cada importação.

## Vendido não apaga

O botão **Vendido** não elimina a linha: escreve a data em `vendido_em` e o
produto sai da lista. É o mesmo para si, mas guarda o histórico — e o histórico
responde a uma pergunta que vale dinheiro: **que produtos chegam habitualmente
ao fim do prazo sem sair?**

Já há duas coisas prontas para isso:

- `GET /api/lotes?vendidos=1` — os últimos 300 vendidos, com a data
- `GET /api/caducados` — produtos que estão na lista com a validade já passada,
  agrupados e ordenados pelos que mais se repetem

Nenhuma delas tem ecrã ainda. Quando tiver uns meses de dados, vale a pena
fazer-lhes um.

## A foto é do produto, não do lote

A foto fica ligada ao PLU. Tira-a uma vez e aparece em todas as entregas
seguintes do mesmo artigo, sem repetir o trabalho. Se quiser também fotografar
um lote específico (uma caixa danificada, por exemplo, para enviar ao
fornecedor), é preciso acrescentar uma coluna `foto` à tabela `lotes`.

A imagem é reduzida no telemóvel antes de subir — 1000 px no lado maior, JPEG a
75%. Uma foto de telemóvel de 4 MB fica em 50-150 KB. Mil produtos fotografados
ocupam à volta de 100 MB.

## Cópias de segurança

```bash
docker compose exec validades node backup.js /dados/copias
```

Escreve a base de dados e as fotos numa pasta com a data. Usa a API de cópia do
SQLite, por isso é seguro com a app a correr — não é o mesmo que copiar o
ficheiro `.db` à mão, que com o WAL ligado pode sair inconsistente.

Para automatizar, uma linha no cron do VPS, ou um fluxo no n8n que corra o
comando e empurre a pasta para o Nextcloud:

```
0 3 * * * cd /caminho/para/validades && docker compose exec -T validades node backup.js /dados/copias
```

Vale a pena apagar as cópias com mais de um mês, senão o volume cresce sem fim.

## Sem rede

Com os dados no servidor, a app precisa de ligação. A interface abre sem rede
(fica em cache), mas a lista não carrega e marcar um produto como vendido
falha, com um aviso e um botão para tentar de novo — a marcação é desfeita no
ecrã para não lhe dar a ideia errada de que ficou guardada.

Na prática incomoda pouco: esta app usa-se a andar pela loja, não no cais de
receção, que é onde o wifi costuma ser mau. A app de conferência, essa, continua
a funcionar inteiramente offline.

Se vier a ser um problema, o caminho é uma fila de escrita local — guardar as
marcações por enviar e sincronizá-las quando a rede voltar.

## Incluir produtos à mão (botão +)

O botão redondo **+** na lista abre três passos: código de barras, produto e
validade. Admin e reponedor podem usar; fica gravado quem incluiu.

- **Leitura do código:** com HTTPS a câmera lê ao vivo; sem HTTPS (por exemplo
  pelo IP da rede local) os navegadores não deixam abrir a câmera ao vivo, e a
  app oferece tirar uma foto do código. Também se pode digitar o número.
  Usa o leitor do próprio navegador quando existe (Chrome no Android) e, nos
  outros, a [ZXing](https://github.com/zxing-js/library) (Apache-2.0), em
  `public/vendor/zxing.min.js`, que só é carregada quando é precisa.
- **Os relatórios não trazem o EAN.** Na primeira vez que um código é lido,
  escolhe-se o produto entre os que vieram nos relatórios, ou cria-se um novo.
  A ligação fica na tabela `eans` e da próxima vez o produto aparece sozinho.
- Produtos criados à mão recebem `plu = 'E' + ean` (ou `'M' + aleatório` sem
  código), para terem foto e pesquisa como os outros. Na lista aparecem como
  "EAN …" e com "Añadido por …" no lugar do albarán.

## A API

Tudo abaixo de `/api/` pede sessão, menos `login` e `sessao`.

| Método | Caminho | Faz |
|---|---|---|
| POST | `/api/login` | `{utilizador, senha}` → cookie de sessão |
| POST | `/api/logout` | termina a sessão |
| GET | `/api/sessao` | `{autenticado, utilizador}` |
| GET | `/api/lotes` | lotes por vender, ordenados pela validade |
| GET | `/api/lotes?vendidos=1` | os últimos 300 vendidos, com `vendido_por` (tela **Vendidos**, **admin**) |
| POST | `/api/lotes/:id/vendido` | marca como vendido |
| POST | `/api/lotes/:id/repor` | desfaz |
| POST | `/api/importar` | `{albaran, proveedor, fecha, itens[], excluidos[]?}` (**admin**). `excluidos` são os retirados na revisão: ficam só no histórico do albarán. O albarán é obrigatório; se já existe devolve `409 albaran_repetido` e não grava nada. Devolve `{novos, atualizados, ignorados, retirados}` |
| GET | `/api/relatorios` | relatórios importados, com contagens |
| DELETE | `/api/relatorios/:albaran` | apaga o relatório; os lotes que também vieram noutro albarán passam para esse, os outros são apagados. Devolve `{apagados, passados}` (**admin**) |
| GET | `/api/utilizadores` | lista os utilizadores (**admin**) |
| POST | `/api/utilizadores` | `{nome, senha, papel}` cria um (**admin**) |
| PATCH | `/api/utilizadores/:id` | `{senha?, papel?}` (**admin**) |
| DELETE | `/api/utilizadores/:id` | apaga um (**admin**) |
| POST | `/api/minha-senha` | `{atual, nova}` troca a própria senha |
| PUT | `/api/minha-foto` | corpo = JPEG ou WebP: a foto do próprio utilizador |
| DELETE | `/api/minha-foto` | remove a própria foto |
| GET | `/api/utilizadores/:id/foto` | a foto de um utilizador |
| PUT | `/api/produtos/:plu/foto` | corpo = JPEG ou WebP |
| GET | `/api/produtos/:plu/foto` | devolve a imagem |
| DELETE | `/api/produtos/:plu/foto` | apaga a foto |
| GET | `/api/caducados` | produtos que caducam sem sair |
| GET | `/api/catalogo?q=&f=` | a base de produtos, com EAN, foto, categoria e entradas; `f` = todos, sem_foto, sem_ean, sem_cat, manuais |
| POST | `/api/produtos/:plu/ean` | `{ean, forcar?}` liga um EAN ao produto; `409 ean_de_outro` se já é de outro |
| DELETE | `/api/produtos/:plu` | elimina um produto da base (cadastro errado): saem o produto, os EAN, a foto e os itens que ainda estão na lista; o histórico de vendidos fica (**admin**) |
| GET | `/api/off/:ean` | o que o Open Food Facts sabe do EAN: `{produto: {nome, marca, quantidade, imagem} \| null}` |
| POST | `/api/produtos/:plu/foto-off` | `{ean?}` guarda a foto do Open Food Facts no produto (pelo EAN dado ou pelos do produto) |
| POST | `/api/fotos-off` | em lote: até 20 produtos com EAN e sem foto por pedido; devolve `{feitos, encontrados, restantes}` (**admin**) |
| DELETE | `/api/eans/:ean` | desliga um EAN (**admin**) |
| POST | `/api/produtos/:plu/fundir` | `{para}` junta um produto criado à mão ao PLU verdadeiro |
| GET | `/api/categorias` | lista as categorias |
| POST | `/api/categorias` | `{nome, cor?}` cria uma (**admin**) |
| PATCH | `/api/categorias/:id` | `{nome?, cor?}` (**admin**) |
| DELETE | `/api/categorias/:id` | apaga; os produtos dela ficam sem categoria (**admin**) |
| POST | `/api/categorias/classificar` | `{plus[], categoria_id \| null}` classifica vários de uma vez |
| PUT | `/api/produtos/:plu/categoria` | `{categoria_id \| null}` classifica um produto |
| GET | `/api/ean/:ean` | a que produto pertence um código de barras (`produto: null` se ainda não se conhece) |
| GET | `/api/produtos?q=` | procura produtos por nome ou PLU, sem ligar a acentos |
| DELETE | `/api/lotes/:id` | elimina um item da lista, sem passar pelos vendidos (**admin**) |
| POST | `/api/lotes/manual` | `{ean?, plu \| nome, caducidad?, lote?, cajas?, unidades?}` inclui um lote à mão; `409 ja_existe` se o mesmo produto com a mesma validade já está na lista |
| PUT | `/api/lotes/:id/comentario` | `{texto}` grava o comentário do item (até 500 caracteres); vazio apaga |
| PUT | `/api/lotes/:id/caducidad` | `{caducidad}` (DD/MM/AAAA ou null) muda a validade de um item da lista; 409 `ja_existe` se repetir |
| PUT | `/api/lotes/:id/desconto` | `{desconto}` (25, 50 ou null) marca ou tira o desconto do item |

O `:plu` é validado contra `^[A-Za-z0-9_-]{1,32}$` antes de tocar no disco, para
que não se possa escrever fora da pasta das fotos.

## Passar a importação para o servidor

Hoje o PDF é lido no telemóvel. Se um dia quiser mandar os relatórios por email
ou deixá-los numa pasta do Nextcloud, o leitor pode mudar-se para o servidor: o
código em `public/app.js` (secção 1) corre tal e qual em Node, só é preciso o
pacote `pdfjs-dist` e um endpoint que receba o ficheiro. A base de dados e o
resto não mudam.

## Licença

MIT, ver [LICENSE](LICENSE). Inclui [pdf.js](https://github.com/mozilla/pdf.js) e
[ZXing](https://github.com/zxing-js/library), ambos Apache-2.0, em `public/vendor/`.
